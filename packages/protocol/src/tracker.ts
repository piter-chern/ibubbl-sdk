// The protocol-2 call tracker: ibubbl:call-state, -warning, -warning-cleared
// and -mute for the embedded dialer. Ported from the dashboard's
// lib/embed-dialer-protocol.ts (origin/main 91bab12). Pure: time, ids and
// the microtask hop are injected.
//
// (@ibubbl/dialer does not use this: its call state machine lives in
// src/state/. The tracker is here so the dashboard can re-export it, P4.)

import { closeReason } from './close-reasons.js'
import type { CallErrorFact, CloseFacts } from './close-reasons.js'
import type { DialerErrorCode } from './errors.js'
import { isoAt } from './messages.js'
import type { CallStateMessage, Protocol2Message } from './messages.js'
import { PROTOCOL_VERSION, warningName } from './states.js'
import type { CallDirection, CallState, RingOutcome } from './states.js'

/** c_ + 16 hex characters, random per call. */
export function newCallRef(random?: () => number): string {
  const bytes = new Uint8Array(8)
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto
  if (!random && c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(bytes)
  } else {
    const next = random ?? Math.random
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(next() * 256)
  }
  return 'c_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** A voice-service call as far as the tracker goes. */
export type CallLike = { on(event: string, listener: (...args: unknown[]) => void): unknown }

/** What the tracker is told about a call when it begins. */
export type CallInfo = { direction: CallDirection; number: string; callId: string | null }

/** The tracker's injected dependencies. */
export type CallTrackerDeps = {
  post: (message: Protocol2Message) => void
  now: () => number
  newRef?: () => string
  /** Runs fn after the current synchronous work (queueMicrotask). */
  defer?: (fn: () => void) => void
  /** Classifies a call 'error' event (the voice adapter knows its vendor's codes; this package
   *  never does). Default: every error is `failed` / call_failed. */
  classifyError?: (err: unknown, call: { direction: CallDirection; opened: boolean }) => CallErrorFact
}

const unclassified = (): CallErrorFact => ({ cause: 'failed', code: 'call_failed' })

/** Tracks calls and posts their protocol-2 messages. */
export type CallTracker = {
  /** A call to report: an inbound ring (first state ringing) or a placed
   *  outbound call (first state connecting). Returns its call_ref; a second
   *  begin for the same call returns the same one and posts nothing. */
  begin(call: object & CallLike, info: CallInfo): string
  /** The call's call_ref / call_id, while it is tracked. */
  ids(call: object): { callRef: string; callId: string | null } | null
  markDeclined(call: object): void
  markHangup(call: object): void
  hasOpened(call: object): boolean
  /** The call ended (the end paths call this after posting their own
   *  messages). The closed message goes out in a microtask, so an error
   *  emitted right after the end is still counted; only once. forced: the
   *  dialer closes a call the voice service closed silently. elsewhere: what
   *  the backend said about an inbound ring (only the first end counts). */
  end(call: object, forced?: DialerErrorCode, elsewhere?: RingOutcome): void
  /** Calls begun and not yet ending (for a silent-close sweep). */
  pending(): object[]
}

type Entry = {
  ref: string
  info: CallInfo
  state: CallState
  beforeReconnect: CallState | null
  seq: number
  opened: boolean
  openedAt: number
  declined: boolean
  localHangup: boolean
  forced: DialerErrorCode | null
  error: CloseFacts['error']
  ending: boolean
  settled: boolean
  // An error was recorded in the current synchronous task (cleared by defer).
  errorThisTask: boolean
  // What the backend said about an inbound ring that stopped here (end()).
  elsewhere: RingOutcome | null
}

const defaultDefer = (fn: () => void): void => {
  if (typeof queueMicrotask === 'function') queueMicrotask(fn)
  else void Promise.resolve().then(fn)
}

/** A call tracker posting through `post`. */
export function createCallTracker({ post, now, newRef = newCallRef, defer = defaultDefer, classifyError = unclassified }: CallTrackerDeps): CallTracker {
  const calls = new Map<object, Entry>()

  const fields = (e: Entry) => {
    e.seq += 1
    return { protocol: PROTOCOL_VERSION, call_ref: e.ref, call_id: e.info.callId, seq: e.seq, at: isoAt(now()) } as const
  }

  const live = (e: Entry) => !e.ending && !e.settled

  const move = (e: Entry, next: CallState, extra: { early_media?: boolean } = {}) => {
    if (!live(e) || e.state === next) return
    const previous = e.state
    e.state = next
    post({ type: 'ibubbl:call-state', ...fields(e), direction: e.info.direction, number: e.info.number, state: next, previous, ...extra })
  }

  const settle = (call: object, e: Entry) => {
    if (e.settled) return
    e.settled = true
    calls.delete(call)
    const { reason, error } = closeReason({
      direction: e.info.direction,
      opened: e.opened,
      declined: e.declined,
      localHangup: e.localHangup,
      forced: e.forced,
      error: e.error,
      elsewhere: e.elsewhere,
    })
    const message: CallStateMessage = {
      type: 'ibubbl:call-state',
      ...fields(e),
      direction: e.info.direction,
      number: e.info.number,
      state: 'closed',
      previous: e.state,
      reason,
      duration_s: e.opened ? Math.max(0, Math.round((now() - e.openedAt) / 1000)) : null,
    }
    if (error) message.error = error
    e.state = 'closed'
    post(message)
  }

  return {
    begin(call, info) {
      const existing = calls.get(call)
      if (existing) return existing.ref
      const first: CallState = info.direction === 'inbound' ? 'ringing' : 'connecting'
      const e: Entry = {
        ref: newRef(),
        info: { direction: info.direction, number: info.number, callId: info.callId ?? null },
        state: first,
        beforeReconnect: null,
        seq: 0,
        opened: false,
        openedAt: 0,
        declined: false,
        localHangup: false,
        forced: null,
        error: null,
        ending: false,
        settled: false,
        errorThisTask: false,
        elsewhere: null,
      }
      calls.set(call, e)
      post({
        type: 'ibubbl:call-state',
        ...fields(e),
        direction: e.info.direction,
        number: e.info.number,
        state: first,
        previous: null,
        ...(first === 'ringing' ? { early_media: false } : {}),
      })
      call.on('ringing', (hasEarlyMedia: unknown) => {
        if (e.info.direction === 'outbound' && e.state === 'connecting') move(e, 'ringing', { early_media: hasEarlyMedia === true })
      })
      call.on('accept', () => {
        if (e.opened || !live(e)) return
        e.opened = true
        e.openedAt = now()
        move(e, 'open')
      })
      call.on('reconnecting', () => {
        if (!live(e) || e.state === 'reconnecting') return
        e.beforeReconnect = e.state
        move(e, 'reconnecting')
      })
      call.on('reconnected', () => {
        if (e.state !== 'reconnecting') return
        move(e, e.beforeReconnect ?? (e.opened ? 'open' : first))
      })
      for (const [event, type] of [['warning', 'ibubbl:call-warning'], ['warning-cleared', 'ibubbl:call-warning-cleared']] as const) {
        call.on(event, (name: unknown) => {
          const n = warningName(name)
          if (n && live(e)) post({ type, ...fields(e), name: n })
        })
      }
      call.on('mute', (isMuted: unknown) => {
        if (live(e)) post({ type: 'ibubbl:call-mute', ...fields(e), muted: isMuted === true })
      })
      call.on('error', (err: unknown) => {
        if (e.settled || e.error) return
        let fact: CallErrorFact
        try {
          fact = classifyError(err, { direction: e.info.direction, opened: e.opened })
        } catch {
          fact = unclassified()
        }
        e.error = { cause: fact.cause, code: fact.code, beforeEnd: false }
        if (e.ending) return
        e.errorThisTask = true
        defer(() => {
          e.errorThisTask = false
        })
      })
      return e.ref
    },
    ids(call) {
      const e = calls.get(call)
      return e ? { callRef: e.ref, callId: e.info.callId } : null
    },
    markDeclined(call) {
      const e = calls.get(call)
      if (e) e.declined = true
    },
    markHangup(call) {
      const e = calls.get(call)
      if (e) e.localHangup = true
    },
    hasOpened(call) {
      return calls.get(call)?.opened ?? false
    },
    end(call, forced, elsewhere) {
      const e = calls.get(call)
      if (!e || e.ending || e.settled) return
      e.ending = true
      if (forced) e.forced = forced
      if (elsewhere) e.elsewhere = elsewhere
      if (e.error && e.errorThisTask) e.error.beforeEnd = true
      defer(() => settle(call, e))
    },
    pending() {
      return [...calls.entries()].filter(([, e]) => !e.ending).map(([call]) => call)
    },
  }
}
