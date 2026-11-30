// Tokens (plan §3, §6A): the app's tokenProvider mints the dialer
// credential (15 min, `max_calls_per_token` calls) through the app's
// server; POST /embed/dialer/token turns it into a voice token (≤ 10 min).
// Both are refreshed at ~50% of their lifetime (jittered), at once on a
// voice-service refusal, on `online` (cuts a retry wait short), on
// visible/resume when the wall clock says one is due (and at once, with a
// fresh registration, when the voice token lapsed meanwhile), and before the call
// that would exceed the credential's call budget. Failures retry on the
// timeout table's schedule (5 / 15 / 45 s, then a minute, jittered,
// Retry-After respected); a refusal whose code is not retryable stops
// everything (fatal). A refresh that returns another session while a call
// is live keeps the current credential to the call's end (session_mismatch).

import {
  createTokenRenewal, DIALER_ERRORS, isDialerErrorCode, isMintTokenResponse, jittered, refreshTokenWithRetry, readAllowance,
} from '@ibubbl/dialer-protocol'
import type { TokenRenewal } from '@ibubbl/dialer-protocol'
import type { CallAllowance, DialerLine, MintTokenResponse, TokenRequestReason } from '@ibubbl/dialer-protocol'
import type { Log } from '../log/logger.js'
import { DIALER_SCOPE, registeredTimer } from '../platform/disposables.js'
import type { DisposalRegistry } from '../platform/disposables.js'
import type { Cancel, Clock, KeyValueStorage, Scheduler } from '../platform/ports.js'
import type { Http } from './http.js'
import { TIMEOUTS } from './timeouts.js'
import { BackendError } from './types.js'
import type { TokenProvider } from './types.js'
import { readVoiceToken } from './wire-readers.js'

/** The session the credential belongs to. */
export type SessionInfo = {
  readonly sessionId: string
  readonly lines: readonly DialerLine[]
  readonly defaultLineId: string
  readonly inbound: boolean
  readonly maxCallsPerToken: number
}

/** What the token manager reports. */
export type TokenEvent =
  | { readonly type: 'session'; readonly session: SessionInfo }
  | { readonly type: 'voiceToken' }
  | { readonly type: 'refreshStarted' }
  | { readonly type: 'failed'; readonly error: BackendError; readonly fatal: boolean; readonly retryInMs: number | null }
  | { readonly type: 'sessionMismatch'; readonly sessionId: string }
  | { readonly type: 'allowance'; readonly allowance: CallAllowance }
  /** A scheduled refresh ran after the voice token had already expired (the tab's timers were frozen). */
  | { readonly type: 'lapsed' }

/** Why a refresh is asked for. */
export type RefreshReason = 'rejected' | 'expiring' | 'online' | 'wall_clock' | 'reconnect' | 'restart' | 'lapsed'

/** The token manager. */
export type TokenManager = {
  start(): void
  refresh(reason: RefreshReason): void
  /** Before each prepare: mints first when the credential's call budget is used up. */
  reserveCall(): Promise<void>
  /** After a token_call_limit refusal: the next reserveCall mints. */
  exhaustCallBudget(): void
  credential(): string | null
  voiceToken(): string | null
  /** The voice token expired by the wall clock (a tab whose timers were frozen, live test F5). */
  voiceLapsed(): boolean
  sessionId(): string | null
  /** A live call ended: adopt a session held back by a mismatch. */
  callEnded(): void
  /** The /token/release beacon was sent (or a call said token_expired): the next use mints first. */
  markReleased(): void
  /** The dialer stopped: no refresh runs until start() again. */
  pause(): void
  /** The session ended (or isn't ours): the next start() mints without offering it (memory and storage). */
  forgetSession(): void
  dispose(): void
}

/** The storage key of the last session id (sessionStorage: per tab). */
export const SESSION_STORAGE_KEY = 'ibubbl.dialer.session_id'

/** A timer is "late" when it fires this far behind schedule (a throttled tab). */
export const LATE_TIMER_MS = 5_000

type Credential = { token: string; sessionId: string; mintedAt: number; expiresAt: number; maxCalls: number; callsUsed: number }
type Voice = { token: string; fetchedAt: number; expiresAt: number }

const asBackendError = (err: unknown): BackendError => {
  if (err instanceof BackendError) return err
  const code = (err as { code?: unknown } | null)?.code
  const message = err instanceof Error ? err.message : 'The token provider failed.'
  if (isDialerErrorCode(code)) return new BackendError(code, message)
  return new BackendError('token_unavailable', message)
}

/** A token manager. */
export function createTokenManager(deps: {
  provider: TokenProvider
  http: Http
  clock: Clock
  scheduler: Scheduler
  random: () => number
  storage: KeyValueStorage | null
  /** A stored session id may be reused (false in a duplicated tab). */
  reuseStoredSession: () => boolean
  registry: DisposalRegistry
  log: Log
  hasLiveCall: () => boolean
  onEvent: (event: TokenEvent) => void
}): TokenManager {
  const { clock, log } = deps
  let cred: Credential | null = null
  let held: Credential | null = null
  let voice: Voice | null = null
  let disposed = false
  let forceMint = false
  let nextReason: TokenRequestReason = 'start'
  let cancelSchedule: Cancel = () => {}
  let dueAt = Number.POSITIVE_INFINITY

  const emit = (event: TokenEvent) => {
    if (!disposed) deps.onEvent(event)
  }

  const timer = (fn: () => void, ms: number) =>
    registeredTimer(deps.registry, (f, t) => deps.scheduler.setTimeout(f, t), DIALER_SCOPE, fn, ms)

  const withTimeout = <T>(work: Promise<T>, ms: number | null): Promise<T> => {
    if (ms === null) return work
    return new Promise<T>((resolve, reject) => {
      const cancel = timer(() => reject(new BackendError('token_unavailable', 'The token provider did not answer in time.')), ms)
      work.then((v) => {
        cancel()
        resolve(v)
      }, (e: unknown) => {
        cancel()
        reject(e instanceof Error ? e : new Error(String(e)))
      })
    })
  }

  const adopt = (minted: MintTokenResponse) => {
    const now = clock.now()
    const exp = Date.parse(minted.expires_at)
    const next: Credential = {
      token: minted.token,
      sessionId: minted.session_id,
      mintedAt: now,
      expiresAt: Number.isFinite(exp) ? exp : now + 15 * 60_000,
      maxCalls: Math.max(1, minted.max_calls_per_token),
      callsUsed: 0,
    }
    if (cred && next.sessionId !== cred.sessionId && deps.hasLiveCall()) {
      held = next
      log.warn('token.session_mismatch', { current: cred.sessionId, returned: next.sessionId })
      emit({ type: 'sessionMismatch', sessionId: next.sessionId })
      return
    }
    cred = next
    deps.storage?.set(SESSION_STORAGE_KEY, next.sessionId)
    emit({
      type: 'session',
      session: { sessionId: next.sessionId, lines: minted.lines, defaultLineId: minted.default_line_id, inbound: minted.inbound, maxCallsPerToken: next.maxCalls },
    })
    const allowance = readAllowance(minted.allowance)
    if (allowance) emit({ type: 'allowance', allowance })
  }

  const mint = async (reason: TokenRequestReason) => {
    const stored = deps.reuseStoredSession() ? deps.storage?.get(SESSION_STORAGE_KEY) ?? null : null
    let minted: unknown
    try {
      minted = await withTimeout(deps.provider({ sessionId: cred?.sessionId ?? stored, reason }), TIMEOUTS.tokenProvider.timeoutMs)
    } catch (err) {
      throw asBackendError(err)
    }
    // Retryable: a proxy or a server hiccup must never stop the dialer (or end a live call).
    if (!isMintTokenResponse(minted)) throw new BackendError('token_unavailable', 'The token provider returned something that is not a dialer token.')
    forceMint = false
    adopt(minted)
  }

  const needsMint = (): boolean => {
    if (!cred || forceMint) return true
    if (cred.callsUsed >= cred.maxCalls) return true
    return clock.now() >= cred.mintedAt + (cred.expiresAt - cred.mintedAt) / 2
  }

  const fetchVoice = async (): Promise<string> => {
    if (needsMint()) await mint(cred ? nextReason : 'start')
    nextReason = 'refresh'
    const c = cred
    if (!c) throw new BackendError('session_ended', 'No dialer credential.')
    let raw: unknown
    try {
      raw = await deps.http.request<unknown>('token', '/token', { method: 'POST', body: {}, credential: c.token, kind: 'token' })
    } catch (err) {
      // 401 token_expired: the dialer token expired or was released; the next attempt mints first.
      if (err instanceof BackendError && err.code === 'token_expired') forceMint = true
      throw err
    }
    const now = clock.now()
    const v = readVoiceToken(raw, now)
    voice = { token: v.token, fetchedAt: now, expiresAt: v.expiresAt }
    if (v.allowance) emit({ type: 'allowance', allowance: v.allowance })
    return v.token
  }

  const voiceLapsed = (): boolean => voice !== null && clock.now() >= voice.expiresAt

  const schedule = () => {
    cancelSchedule()
    const c = cred
    const v = voice
    if (!c || !v || disposed) return
    const credDue = c.mintedAt + (c.expiresAt - c.mintedAt) / 2
    const voiceDue = v.fetchedAt + (v.expiresAt - v.fetchedAt) / 2
    dueAt = Math.min(credDue, voiceDue)
    const wait = Math.max(1_000, jittered(dueAt - clock.now(), deps.random))
    const expected = clock.now() + wait
    cancelSchedule = timer(() => {
      const late = clock.now() - expected
      log.info('token.refresh', { reason: 'scheduled', late_ms: late > LATE_TIMER_MS ? late : 0 })
      // Frozen past the voice token's expiry: the registration lapsed with it (Safari background tabs, F5).
      if (voiceLapsed()) emit({ type: 'lapsed' })
      emit({ type: 'refreshStarted' })
      renewal.run()
    }, wait)
  }

  // A new renewal per start(): a fatal refusal stops one for good, and start() after `stopped` begins again.
  let generation = 0
  let paused = false
  const makeRenewal = (gen: number): TokenRenewal => createTokenRenewal({
    refresh: refreshTokenWithRetry,
    delays: TIMEOUTS.token.retry.kind === 'schedule' ? TIMEOUTS.token.retry.delays : [],
    fetchToken: fetchVoice,
    updateToken: () => {
      emit({ type: 'voiceToken' })
      schedule()
    },
    alive: () => !disposed && !paused && gen === generation,
    isFatal: (err) => {
      const e = asBackendError(err)
      if (DIALER_ERRORS[e.code].retryable) return false
      emit({ type: 'failed', error: e, fatal: true, retryInMs: null })
      return true
    },
    isRateLimited: (err) => asBackendError(err).code === 'rate_limited',
    retryAfterMs: (err) => asBackendError(err).retryAfterMs,
    jitter: (ms) => jittered(ms, deps.random),
    onHealth: () => {},
    onFailure: (err, next) => emit({ type: 'failed', error: asBackendError(err), fatal: false, retryInMs: next }),
    setTimer: (fn, ms) => {
      timer(fn, ms)
    },
  })
  let renewal = makeRenewal(generation)

  return {
    start() {
      if (paused) {
        paused = false
        generation += 1
        renewal = makeRenewal(generation)
      }
      renewal.run()
    },
    refresh(reason) {
      if (disposed || paused) return
      log.debug('token.refresh', { reason })
      if (reason === 'online') {
        if (renewal.isRunning() || clock.now() >= dueAt) renewal.run()
        return
      }
      if (reason === 'wall_clock') {
        if (clock.now() >= dueAt) {
          emit({ type: 'refreshStarted' })
          renewal.run()
        }
        return
      }
      if (reason === 'restart' || reason === 'reconnect') {
        nextReason = reason
        if (reason === 'restart') forceMint = true
      }
      renewal.run()
    },
    async reserveCall() {
      if (!cred || cred.callsUsed >= cred.maxCalls || forceMint) {
        await mint('call_limit')
      }
      if (cred) cred.callsUsed += 1
    },
    exhaustCallBudget() {
      if (cred) cred.callsUsed = cred.maxCalls
    },
    credential: () => cred?.token ?? null,
    voiceToken: () => voice?.token ?? null,
    voiceLapsed,
    sessionId: () => cred?.sessionId ?? null,
    callEnded() {
      if (!held) return
      const next = held
      held = null
      cred = next
      deps.storage?.set(SESSION_STORAGE_KEY, next.sessionId)
      voice = null
      renewal.run()
    },
    markReleased() {
      forceMint = true
    },
    pause() {
      paused = true
      cancelSchedule()
    },
    forgetSession() {
      cred = null
      held = null
      voice = null
      deps.storage?.remove(SESSION_STORAGE_KEY)
    },
    dispose() {
      disposed = true
      cancelSchedule()
    },
  }
}
