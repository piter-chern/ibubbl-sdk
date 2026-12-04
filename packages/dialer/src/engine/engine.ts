// The engine: the composition root at run time. It feeds transport, backend,
// media, timer and lifecycle events into the two state machines, executes
// their effects, keeps the snapshot and hands public events to the API.
//
// Run to completion: an event that arrives while effects are running is
// queued and handled right after, in the same synchronous turn; public
// events go out only after the snapshot is published, so a listener always
// sees the new state and may call back into the dialer.

import {
  allowanceSummary, createErrorThrottle, DIALER_ERRORS, errorInfo, jittered, newCallRef,
} from '@ibubbl/dialer-protocol'
import type { CallAllowance, DialerErrorCode, DialerLine } from '@ibubbl/dialer-protocol'
import { BackendError } from '../backend/types.js'
import { createCallsApi } from '../backend/calls-api.js'
import type { CallsApi } from '../backend/calls-api.js'
import { createBeacons } from '../backend/beacons.js'
import type { Beacons } from '../backend/beacons.js'
import type { Http } from '../backend/http.js'
import { createTokenManager } from '../backend/token-manager.js'
import type { RefreshReason, TokenEvent, TokenManager } from '../backend/token-manager.js'
import type { EndTarget, TokenProvider } from '../backend/types.js'
import { consoleWarnOnce } from '../log/logger.js'
import type { Log } from '../log/logger.js'
import { createAudioUnlock } from '../media/audio-unlock.js'
import type { AudioUnlock } from '../media/audio-unlock.js'
import { createDeviceManager } from '../media/devices.js'
import type { AudioDevices, DeviceManager, DeviceWarning } from '../media/devices.js'
import { probeMicrophone } from '../media/mic-permission.js'
import { applyRingtone } from '../media/ringtone.js'
import { callScope, DIALER_SCOPE, registeredTimer } from '../platform/disposables.js'
import type { DisposalRegistry } from '../platform/disposables.js'
import type { Cancel, Platform, TabChannel } from '../platform/ports.js'
import { startInboundCall, startOutboundCall, transitionCall } from '../state/call-machine.js'
import type { CallEvent, CallModel, TransitionOutcome, UserCallEvent } from '../state/call-machine.js'
import { DESTROY_WHILE_RINGING, INITIAL_DIALER, transitionDialer } from '../state/dialer-machine.js'
import type { DialerEvent, DialerModel } from '../state/dialer-machine.js'
import { pageCloseOrder } from '../state/effects.js'
import type { CallPublicEvent, DialerPublicEvent, Effect, EndTargetRef, TimerName } from '../state/effects.js'
import type { VoiceCallHandle, VoiceTransport, TransportDeviceEvent } from '../transport/voice-transport.js'
import { bindCall } from './call-runner.js'
import { createEffectExecutor } from './effect-executor.js'
import type { EffectHandlers, EffectExecutor } from './effect-executor.js'
import { callSnapshot, SnapshotStore } from './snapshot-store.js'
import type { CallSnapshot, DialerSnapshot, LiveCall } from './snapshot-store.js'

// ---------------------------------------------------------------------------
// Types the API layer reads (types only)
// ---------------------------------------------------------------------------

/** An error the engine hands the API (the API turns it into a public error class). */
export type EngineErrorData = {
  readonly isEngineError: true
  readonly code: DialerErrorCode
  readonly retryable: boolean
  readonly message: string
  readonly status: number | null
  readonly retryAfterMs: number | null
  readonly detail: Readonly<Record<string, unknown>> | null
  readonly requestId: string | null
}

/** A public dialer event (state machine ones plus the engine's own). */
export type DialerEngineEvent =
  | DialerPublicEvent
  | { readonly name: 'incoming'; readonly callRef: string }
  | { readonly name: 'allowance'; readonly allowance: CallAllowance }
  | { readonly name: 'limitReached'; readonly allowance: CallAllowance | null; readonly error: EngineErrorData | null }
  | { readonly name: 'audio'; readonly playable: boolean }
  | { readonly name: 'liveCalls'; readonly calls: readonly LiveCall[] }

/** What the engine tells the API. */
export type EngineEvent =
  /** error: the backend's refusal behind the dialer's `error`/`tokenRefreshFailed` (a token request iBubbl
   *  refused, or the failed microphone at start); null for every other event and for errors with no such answer. */
  | { readonly target: 'dialer'; readonly event: DialerEngineEvent; readonly error: EngineErrorData | null }
  /** error: the backend's refusal behind a call's `error`/`closed` event (its sentence, status and
   *  detail, the same as the rejection of call()); null for errors that have no backend answer. */
  | { readonly target: 'call'; readonly callRef: string; readonly event: CallPublicEvent; readonly durationS: number | null; readonly error: EngineErrorData | null }

/** The "Calling from" preview of conversationLineFor(). */
export type { LinePreview, PreviewLine } from '../backend/wire-readers.js'
import type { LinePreview } from '../backend/wire-readers.js'

/** Engine options (validated by the API). */
export type EngineOptions = {
  readonly playIncomingRingtone: boolean
  readonly debugLog: boolean
  readonly protectRinging: boolean
  readonly closeProtection: boolean
}

/** The engine, as the API uses it. */
export interface Engine {
  start(): Promise<void>
  call(to: string, options: { lineId: string | null; idempotencyKey: string | null }): Promise<string>
  /** A user command on a call; throws EngineErrorData invalid_state when it doesn't fit. */
  command(callRef: string, command: UserCallEvent): void
  reconnect(): Promise<void>
  destroy(): Promise<void>
  enableAudio(): Promise<boolean>
  conversationLineFor(to: string): Promise<LinePreview>
  endLiveCall(callId: string): Promise<void>
  devices(): Promise<AudioDevices>
  setInputDevice(deviceId: string): Promise<void>
  setOutputDevice(deviceId: string): Promise<void>
  getSnapshot(): DialerSnapshot
  subscribe(listener: () => void): () => void
  /** A call's snapshot, also for a recently closed one. */
  callSnapshot(callRef: string): CallSnapshot | null
  onEvent(sink: (event: EngineEvent) => void): void
  /** The effect kinds the executor handles (the effect-coverage test reads it). */
  handledEffectKinds(): readonly string[]
  readonly log: Log
}

/** What createEngine (create.ts) hands the engine. */
export type EngineDeps = {
  readonly platform: Platform
  readonly registry: DisposalRegistry
  readonly log: Log
  readonly http: Http
  readonly tokenProvider: TokenProvider
  readonly loadTransport: () => Promise<VoiceTransport>
  readonly options: EngineOptions
}

// ---------------------------------------------------------------------------

/** The "leave page?" text while a call rings (protectRinging). */
export const RINGING_PROMPT = 'A call is ringing. If you leave, this page can no longer answer it.'
/** The one-time console warning for destroy() during a ring (R7-1). */
export const DESTROY_WHILE_RINGING_MESSAGE = 'destroy() during a ringing call: this page can no longer answer it (other tabs and the dashboard keep ringing); create the Dialer once at the app root'

/** How often other tabs' live calls are polled (this tab's own are listed at once). */
export const LIVE_CALLS_POLL_MS = 30_000

/** How long start() waits for another tab to claim a stored session. */
export const DUPLICATE_TAB_PROBE_MS = 100
/** Recently closed calls kept so Call objects can still read their end. */
export const RECENT_CLOSED = 20
const TAB_CHANNEL = 'ibubbl.dialer'

/** The engine's error (the API turns it into a public error class by its fields). */
export class EngineFailure extends Error implements EngineErrorData {
  readonly isEngineError = true as const
  readonly code: DialerErrorCode
  readonly retryable: boolean
  readonly status: number | null
  readonly retryAfterMs: number | null
  readonly detail: Readonly<Record<string, unknown>> | null
  readonly requestId: string | null

  constructor(code: DialerErrorCode, message: string, extras: { status?: number | null; retryAfterMs?: number | null; detail?: Readonly<Record<string, unknown>> | null; requestId?: string | null } = {}) {
    super(message)
    this.name = 'EngineFailure'
    this.code = code
    this.retryable = DIALER_ERRORS[code].retryable
    this.status = extras.status ?? null
    this.retryAfterMs = extras.retryAfterMs ?? null
    this.detail = extras.detail ?? null
    this.requestId = extras.requestId ?? null
  }
}

/** An EngineFailure from a code (or a BackendError). */
export function engineError(source: DialerErrorCode | BackendError, message?: string, detail?: Readonly<Record<string, unknown>>): EngineFailure {
  if (source instanceof BackendError) {
    return new EngineFailure(source.code, source.message, { status: source.status || null, retryAfterMs: source.retryAfterMs, detail: source.detail, requestId: source.requestId })
  }
  return new EngineFailure(source, message ?? source, { detail: detail ?? null })
}

const asBackend = (err: unknown): BackendError =>
  err instanceof BackendError ? err : new BackendError('unknown_error', err instanceof Error ? err.message : 'Unexpected error.')

const wireTarget = (t: EndTargetRef): EndTarget => ('callId' in t ? { call_id: t.callId } : { attempt_id: t.attemptId })

type CallEntry = { model: CallModel; handle: VoiceCallHandle | null }
/** A dialer job may carry the failure behind its event (a token refusal, the failed microphone), so the
 *  error events it emits report that failure and no other, even when the job was queued. */
type Job = { kind: 'call'; callRef: string; event: CallEvent } | { kind: 'dialer'; event: DialerEvent; failure?: BackendError }
type Waiter = { resolve: () => void; reject: (e: EngineFailure) => void }

/** Builds the engine. Nothing is started until start(). */
export function createEngineCore(deps: EngineDeps): Engine {
  const { platform, registry, log, options } = deps
  const { clock, scheduler, lifecycle } = platform
  const callsApi: CallsApi = createCallsApi({ http: deps.http, credential: () => tokens.credential(), scheduler, registry, random: platform.random, log })
  const beacons: Beacons = createBeacons({ beacon: platform.beacon, base: deps.http.base, log })

  let dialer: DialerModel = INITIAL_DIALER
  const calls = new Map<string, CallEntry>()
  const recent = new Map<string, CallModel>()
  let transport: VoiceTransport | null = null
  let transportLoad: Promise<VoiceTransport> | null = null
  let lines: readonly DialerLine[] = []
  let defaultLineId: string | null = null
  let sessionId: string | null = null
  let allowance: CallAllowance | null = null
  /** Other tabs' (and the server's view of this tab's) live calls, from the last /calls/live poll. */
  let serverLive: readonly LiveCall[] = []
  /** The merged list last published (stable object until its content changes). */
  let liveCalls: readonly LiveCall[] = []
  let liveSignature = ''
  const ownLiveCache = new Map<string, LiveCall>()
  let livePollStarted = false
  let ignoredEvents = 0
  let duplicateTab = false
  let promptArmed = false
  let sink: (event: EngineEvent) => void = () => {}
  const outbox: EngineEvent[] = []
  const timers = new Map<string, Cancel>()
  const pendingCalls = new Map<string, { resolve: (ref: string) => void; reject: (e: EngineFailure) => void }>()
  const prepareErrors = new Map<string, BackendError>()
  const detailsInFlight = new Set<string>()
  const readyWaiters: Waiter[] = []
  const throttle = createErrorThrottle()
  let audioWatch: Cancel | null = null
  let engineDestroyed = false

  // ---- tokens ---------------------------------------------------------------
  const tokens: TokenManager = createTokenManager({
    provider: deps.tokenProvider,
    http: deps.http,
    clock,
    scheduler,
    random: platform.random,
    storage: platform.storage,
    reuseStoredSession: () => !duplicateTab,
    registry,
    log,
    hasLiveCall: () => hasLiveCall(),
    onEvent: (e) => onTokenEvent(e),
  })

  /** A session that ended (or isn't ours) is never offered again by a later start() — but only once no
   *  call is live: a live call still ends with this credential (/calls/end, its beacon). */
  function forgetDeadSession() {
    if (dialer.status !== 'stopped' || hasLiveCall()) return
    if (dialer.error && (dialer.error.code === 'session_ended' || dialer.error.code === 'session_mismatch')) tokens.forgetSession()
  }

  function hasLiveCall(): boolean {
    return [...calls.values()].some((c) => c.model.status !== 'closed')
  }

  // ---- media ------------------------------------------------------------------
  const audio: AudioUnlock = createAudioUnlock({ routing: () => transport?.audio ?? null, silentAudio: platform.silentAudio })
  const devices: DeviceManager = createDeviceManager({
    md: platform.mediaDevices,
    routing: () => transport?.audio ?? null,
    registry,
    onWarning: (w) => onDeviceWarning(w, true),
    onWarningCleared: (w) => onDeviceWarning(w, false),
  })

  const store = new SnapshotStore(buildSnapshot())

  // ---- tab channel (duplicate-tab check) --------------------------------------
  const channel: TabChannel | null = platform.channel(TAB_CHANNEL)
  if (channel) {
    registry.add(DIALER_SCOPE, 'channel', () => channel.close())
    registry.add(DIALER_SCOPE, 'listener', channel.onMessage((msg) => {
      const m = msg as { type?: unknown; sessionId?: unknown } | null
      if (!m || typeof m.sessionId !== 'string') return
      if (m.type === 'who' && m.sessionId === sessionId) channel.post({ type: 'mine', sessionId })
      if (m.type === 'mine' && m.sessionId === platform.storage?.get('ibubbl.dialer.session_id')) duplicateTab = true
    }))
  }

  // ---- lifecycle: installed now, before any voice device exists (#473 order) ----
  registry.add(DIALER_SCOPE, 'listener', lifecycle.onPageHide(() => pageHide()))
  registry.add(DIALER_SCOPE, 'listener', lifecycle.onPageShow((e) => {
    if (e.persisted) dispatchDialer({ type: 'pageshowPersisted' })
    else if (dialer.status !== 'idle') wakeCheck()
  }))
  registry.add(DIALER_SCOPE, 'listener', lifecycle.onVisible(() => wakeCheck()))
  registry.add(DIALER_SCOPE, 'listener', lifecycle.onResume(() => wakeCheck()))

  /** A tab that wakes (visible, resume, pageshow): if its timers were frozen past the voice token's
   *  expiry, its registration lapsed with it — say so and register again (live test F5: Safari
   *  background tabs missed rings while reporting ready). Otherwise refresh when one is due. */
  function wakeCheck() {
    dispatchDialer(tokens.voiceLapsed() ? { type: 'registrationLapsed', callLive: hasLiveCall() } : { type: 'wallClockCheck' })
  }
  registry.add(DIALER_SCOPE, 'listener', lifecycle.onOnline(() => {
    for (const p of callsApi.pendingEnds()) p.runNow()
    dispatchDialer({ type: 'online' })
  }))
  registry.add(DIALER_SCOPE, 'listener', lifecycle.onOffline(() => dispatchDialer({ type: 'offline' })))

  // ---- snapshot ----------------------------------------------------------------
  function activeEntry(): CallEntry | null {
    for (const c of calls.values()) {
      const s = c.model.status
      if (c.model.direction === 'outbound' || !['incoming', 'settling'].includes(s)) return c
    }
    return null
  }

  function buildSnapshot(): DialerSnapshot {
    const active = activeEntry()
    const incoming = [...calls.values()].filter((c) => c.model.direction === 'inbound' && ['incoming', 'settling'].includes(c.model.status))
    return {
      status: dialer.status,
      isReady: dialer.status === 'ready' || dialer.status === 'refreshing',
      sessionId,
      lines,
      defaultLineId,
      allowance,
      audioPlayable: audio.playable(),
      activeCall: active ? callSnapshot(active.model) : null,
      incomingCalls: incoming.map((c) => callSnapshot(c.model)),
      liveCalls: mergedLiveCalls(),
      warnings: dialer.warnings,
      ignoredEvents,
      error: dialer.error,
    }
  }

  // ---- dispatch (run to completion) ----------------------------------------------
  let draining = false
  let flushing = false
  const queue: Job[] = []

  function dispatch(job: Job): TransitionOutcome | null {
    if (draining) {
      queue.push(job)
      return null
    }
    draining = true
    let first: TransitionOutcome
    try {
      first = run(job)
      while (queue.length > 0) run(queue.shift() as Job)
    } finally {
      draining = false
    }
    afterDrain()
    return first
  }

  function dispatchCall(callRef: string, event: CallEvent): TransitionOutcome | null {
    return dispatch({ kind: 'call', callRef, event })
  }

  function dispatchDialer(event: DialerEvent, failure?: BackendError): TransitionOutcome | null {
    return dispatch(failure ? { kind: 'dialer', event, failure } : { kind: 'dialer', event })
  }

  function run(job: Job): TransitionOutcome {
    if (job.kind === 'dialer') {
      const r = transitionDialer(dialer, job.event)
      if (r.outcome !== 'applied') {
        if (job.event.type !== 'start' && job.event.type !== 'reconnect' && job.event.type !== 'destroy') noteIgnored('dialer.ignored_event', { state: dialer.status, event: job.event.type })
        return r.outcome
      }
      const before = dialer.status
      dialer = r.state
      emitFailure = job.failure ?? null
      try {
        for (const e of r.effects) executor.execute(e)
      } finally {
        emitFailure = null
      }
      if (before !== dialer.status) onDialerStatus(before)
      return 'applied'
    }
    const entry = calls.get(job.callRef)
    if (!entry) {
      if ('callRef' in job.event) noteIgnored('call.ignored_event', { state: 'gone', event: job.event.type })
      return 'stale'
    }
    const r = transitionCall(entry.model, job.event)
    if (r.outcome === 'ignored' || r.outcome === 'stale') {
      if ('callRef' in job.event) noteIgnored('call.ignored_event', { state: entry.model.status, event: job.event.type, stale: r.outcome === 'stale' })
      return r.outcome
    }
    if (r.outcome === 'invalid_state') return r.outcome
    const prev = entry.model
    entry.model = r.state
    if (prev.status !== r.state.status) log.debug('call.state', { call_ref: prev.callRef, from: prev.status, to: r.state.status, remote_number: prev.remoteNumber, contact_name: r.state.contactName })
    for (const e of r.effects) executor.execute(e)
    if (prev.status === 'preparing' && r.state.status !== 'preparing') settlePending(r.state)
    if (r.state.status === 'closed') finalize(job.callRef)
    return 'applied'
  }

  function noteIgnored(event: 'dialer.ignored_event' | 'call.ignored_event', fields: Record<string, unknown>) {
    ignoredEvents += 1
    log.debug(event, fields)
  }

  /** This tab's answered calls (F13: listed at once, from local state) plus the server's rows for
   *  other tabs. A server row for a call this tab owned (live, or just closed: placed here or
   *  answered here) is dropped: local state is newer. A call that only rang here and closed
   *  (answered elsewhere, missed, ignored) is someone else's now, so its server row stays (live
   *  test F2). Returns the same array until the content changes. */
  function mergedLiveCalls(): readonly LiveCall[] {
    const own: LiveCall[] = []
    for (const c of calls.values()) {
      const m = c.model
      if (!m.opened || !m.callId || m.status === 'closed') continue
      const key = `${m.callId}|${m.direction}|${m.lineNumber ?? ''}`
      let row = ownLiveCache.get(key)
      if (!row) {
        row = Object.freeze({ id: m.callId, direction: m.direction, lineNumber: m.lineNumber, ownedHere: true })
        ownLiveCache.set(key, row)
      }
      own.push(row)
    }
    const local = new Set<string>(own.map((r) => r.id))
    for (const m of recent.values()) if (m.callId && (m.direction === 'outbound' || m.opened)) local.add(m.callId)
    const next = [...own, ...serverLive.filter((r) => !local.has(r.id))]
    const signature = next.map((r) => `${r.id}|${r.direction}|${r.lineNumber ?? ''}|${r.ownedHere ? 1 : 0}`).join(',')
    if (signature !== liveSignature) {
      liveSignature = signature
      liveCalls = next
      for (const key of [...ownLiveCache.keys()]) if (!own.some((r) => `${r.id}|${r.direction}|${r.lineNumber ?? ''}` === key)) ownLiveCache.delete(key)
      emitDialer({ name: 'liveCalls', calls: next })
    }
    return liveCalls
  }

  function afterDrain() {
    const ringing = [...calls.values()].some((c) => c.model.status === 'incoming')
    const arm = options.protectRinging && ringing
    if (arm !== promptArmed) {
      promptArmed = arm
      lifecycle.setLeavePrompt(arm ? RINGING_PROMPT : null)
    }
    store.publish(buildSnapshot())
    flush()
  }

  function flush() {
    if (flushing) return
    flushing = true
    try {
      while (outbox.length > 0) {
        const e = outbox.shift() as EngineEvent
        try {
          sink(e)
        } catch (err) {
          log.error('listener.threw', { error: err })
        }
      }
    } finally {
      flushing = false
    }
  }

  function emitDialer(event: DialerEngineEvent) {
    outbox.push({ target: 'dialer', event, error: null })
  }

  function publishOutsideDrain() {
    if (draining) return
    afterDrain()
  }

  // ---- call lifecycle -------------------------------------------------------------------
  function settlePending(m: CallModel) {
    const p = pendingCalls.get(m.callRef)
    if (!p) return
    pendingCalls.delete(m.callRef)
    const failed = prepareErrors.get(m.callRef)
    prepareErrors.delete(m.callRef)
    if (m.status === 'closed' && m.closeReason === 'failed' && failed) p.reject(engineError(failed))
    else p.resolve(m.callRef)
  }

  function finalize(callRef: string) {
    const entry = calls.get(callRef)
    if (!entry) return
    calls.delete(callRef)
    recent.set(callRef, entry.model)
    while (recent.size > RECENT_CLOSED) recent.delete(recent.keys().next().value as string)
    registry.disposeScope(callScope(callRef))
    detailsInFlight.delete(callRef)
    for (const key of [...timers.keys()]) if (key.startsWith(`${callRef}|`)) timers.delete(key)
    tokens.callEnded()
    if (!hasLiveCall()) {
      dispatchDialer({ type: 'callsEnded' })
      forgetDeadSession()
    }
    if (dialer.status !== 'destroyed') refreshLiveCalls()
  }

  function bind(callRef: string, handle: VoiceCallHandle) {
    const entry = calls.get(callRef)
    if (entry) entry.handle = handle
    const off = bindCall(callRef, handle, () => clock.now(), (event) => dispatchCall(callRef, event))
    registry.add(callScope(callRef), 'listener', off)
  }

  // ---- token / transport / device events ---------------------------------------------------
  function onTokenEvent(e: TokenEvent) {
    switch (e.type) {
      case 'session':
        sessionId = e.session.sessionId
        lines = e.session.lines
        defaultLineId = e.session.defaultLineId
        publishOutsideDrain()
        return
      case 'voiceToken':
        dispatchDialer({ type: 'credentialsReady' })
        return
      case 'refreshStarted':
        dispatchDialer({ type: 'refreshStarted' })
        return
      case 'failed':
        lastFailure = e.error
        dispatchDialer({ type: 'refreshFailed', error: errorInfo(e.error.code), fatal: e.fatal, retryInMs: e.retryInMs, callLive: hasLiveCall() }, e.error)
        return
      case 'sessionMismatch':
        emitDialer({ name: 'warning', warning: 'session_mismatch' })
        publishOutsideDrain()
        return
      case 'allowance':
        setAllowance(e.allowance)
        return
      case 'lapsed':
        dispatchDialer({ type: 'registrationLapsed', callLive: hasLiveCall() })
        return
    }
  }
  let lastFailure: BackendError | null = null
  /** The failure of the dialer job whose effects are running (see Job); null outside one. */
  let emitFailure: BackendError | null = null

  function setAllowance(next: CallAllowance) {
    allowance = next
    emitDialer({ name: 'allowance', allowance: next })
    if (allowanceSummary(next)?.level === 'stop') emitDialer({ name: 'limitReached', allowance: next, error: null })
    publishOutsideDrain()
  }

  function onDeviceEvent(e: TransportDeviceEvent) {
    switch (e.type) {
      case 'registering':
        return
      case 'deviceCreated':
        // The shared AudioContext exists now (if the click didn't create it already): watch it, report it.
        watchAudio()
        emitDialer({ name: 'audio', playable: audio.playable() })
        publishOutsideDrain()
        return
      case 'registered':
        dispatchDialer({ type: 'registered' })
        return
      case 'unregistered':
        // Dropped because the voice token lapsed (a frozen tab): a lapse recovery, not a lost slot, so it
        // doesn't use the one re-register. With a call live, the plain path keeps its re-register.
        dispatchDialer(tokens.voiceLapsed() && !hasLiveCall() ? { type: 'registrationLapsed', callLive: false } : { type: 'unregistered' })
        return
      case 'tokenWillExpire':
        dispatchDialer({ type: 'tokenWillExpire' })
        return
      case 'tokenRejected':
        dispatchDialer({ type: 'tokenRejected' })
        return
      case 'deviceError':
        // Live test F7: a network blip during a call brought 2–3 connection errors from the device though the
        // call recovered. While a call is answered (it has its own reconnecting / closed), or the dialer is
        // already degraded or offline (its warning says so), such an error is logged, not emitted.
        if (e.code === 'connection_failed' && (dialer.status === 'degraded' || !dialer.online || [...calls.values()].some((c) => c.model.status === 'open' || c.model.status === 'reconnecting'))) {
          log.warn('dialer.error', { code: e.code, source: 'device', suppressed: true })
          return
        }
        if (throttle.allow({ code: e.code, source: 'device' }, clock.now())) {
          emitDialer({ name: 'error', error: errorInfo(e.code) })
          log.warn('dialer.error', { code: e.code, source: 'device' })
          publishOutsideDrain()
        }
        return
      case 'incoming':
        onIncoming(e.call)
        return
      case 'log':
        log.warn('transport.log', { level: e.level, line: e.line })
        return
    }
  }

  function onIncoming(handle: VoiceCallHandle) {
    if (dialer.status === 'destroyed' || dialer.status === 'stopped') return
    const callRef = newCallRef(platform.random)
    const { state, effects } = startInboundCall({ callRef, from: handle.remoteNumber, callId: handle.callId })
    calls.set(callRef, { model: state, handle: null })
    bind(callRef, handle)
    emitDialer({ name: 'incoming', callRef })
    if (!audio.playable()) emitDialer({ name: 'warning', warning: 'audio_blocked' })
    draining = true
    try {
      for (const eff of effects) executor.execute(eff)
      while (queue.length > 0) run(queue.shift() as Job)
    } finally {
      draining = false
    }
    afterDrain()
  }

  function onDeviceWarning(w: DeviceWarning, raised: boolean) {
    const active = activeEntry()
    if (active && active.model.status !== 'closed') {
      dispatchCall(active.model.callRef, raised ? { type: 'warning', name: w, callRef: active.model.callRef } : { type: 'warningCleared', name: w, callRef: active.model.callRef })
      return
    }
    emitDialer(raised ? { name: 'warning', warning: w } : { name: 'warningCleared', warning: w })
    publishOutsideDrain()
  }

  function onDialerStatus(before: DialerModel['status']) {
    log.info('dialer.state', { from: before, to: dialer.status })
    if (dialer.status === 'ready') {
      if (before === 'starting' && !audio.playable()) emitDialer({ name: 'warning', warning: 'audio_blocked' })
      for (const w of readyWaiters.splice(0)) w.resolve()
      refreshLiveCalls()
      startLivePoll()
    }
    if (dialer.status === 'stopped') {
      tokens.pause()
      forgetDeadSession()
    }
    if (dialer.status === 'stopped' || dialer.status === 'destroyed') {
      const err = dialer.status === 'stopped'
        ? (lastFailure && !DIALER_ERRORS[lastFailure.code].retryable ? engineError(lastFailure) : engineError(dialer.error?.code ?? 'unknown_error'))
        : engineError('invalid_state', 'The dialer was destroyed.')
      for (const w of readyWaiters.splice(0)) w.reject(err)
    }
  }

  async function ensureTransport(): Promise<VoiceTransport> {
    if (transport) return transport
    if (!transportLoad) {
      transportLoad = deps.loadTransport().then((t) => {
        transport = t
        // Loaded after destroy(): attach nothing (the registry is already empty).
        if (engineDestroyed) return t
        registry.add(DIALER_SCOPE, 'listener', t.on((e) => {
          try {
            onDeviceEvent(e)
          } catch (err) {
            log.error('effect.failed', { kind: 'device-event', error: err })
          }
        }))
        registry.add(DIALER_SCOPE, 'listener', () => {
          audioWatch?.()
          audioWatch = null
        })
        return t
      })
    }
    return transportLoad
  }

  /** (Re)attaches the AudioContext statechange listener: the context exists only once a Device was
   *  created or the click created it, so this runs after each of those. */
  function watchAudio() {
    if (!transport || engineDestroyed) return
    audioWatch?.()
    audioWatch = transport.audio.onAudioContextStateChange(() => {
      emitDialer({ name: 'audio', playable: audio.playable() })
      publishOutsideDrain()
    })
  }

  function refreshLiveCalls() {
    if (!tokens.credential() || engineDestroyed || dialer.status === 'stopped') return
    void callsApi.live().then((rows) => {
      serverLive = rows.map((c) => ({ id: c.id, direction: c.direction, lineNumber: c.lineNumber, ownedHere: c.ownedHere }))
      publishOutsideDrain()
    }, (err: unknown) => log.debug('backend.failure', { call: 'live', error: err }))
  }

  /** Other tabs' calls only reach this tab through the server: poll every LIVE_CALLS_POLL_MS while running. */
  function startLivePoll() {
    if (livePollStarted || engineDestroyed) return
    livePollStarted = true
    const tick = () => {
      if (engineDestroyed) return
      if (dialer.status === 'ready' || dialer.status === 'refreshing' || dialer.status === 'degraded') refreshLiveCalls()
      registeredTimer(registry, (f, t) => scheduler.setTimeout(f, t), DIALER_SCOPE, tick, LIVE_CALLS_POLL_MS)
    }
    registeredTimer(registry, (f, t) => scheduler.setTimeout(f, t), DIALER_SCOPE, tick, LIVE_CALLS_POLL_MS)
  }

  // ---- page close: synchronous, in order -------------------------------------------------
  function pageHide() {
    const effects: Effect[] = []
    const closedRefs: string[] = []
    draining = true
    try {
      for (const [ref, entry] of calls) {
        const r = transitionCall(entry.model, { type: 'pagehide' })
        if (r.outcome !== 'applied') continue
        entry.model = r.state
        effects.push(...r.effects)
        if (r.state.status === 'closed') closedRefs.push(ref)
      }
      const d = transitionDialer(dialer, { type: 'pagehide' })
      if (d.outcome === 'applied') {
        dialer = d.state
        effects.push(...d.effects)
      }
      const ordered = effects.map((e, i) => ({ e, i })).sort((a, b) => pageCloseOrder(a.e) - pageCloseOrder(b.e) || a.i - b.i)
      let pendingDone = false
      for (const { e } of ordered) {
        if (!pendingDone && pageCloseOrder(e) === 2) {
          pendingDone = true
          beaconPendingEnds()
        }
        executor.execute(e)
      }
      if (!pendingDone) beaconPendingEnds()
      for (const ref of closedRefs) finalize(ref)
      while (queue.length > 0) run(queue.shift() as Job)
    } finally {
      draining = false
    }
    afterDrain()
  }

  function beaconPendingEnds() {
    const c = tokens.credential()
    if (!c) return
    for (const p of callsApi.pendingEnds()) beacons.endCall(c, p.target)
  }

  // ---- effects ---------------------------------------------------------------------------
  const timerKey = (scope: string, name: TimerName) => `${scope}|${name}`

  const handlers: EffectHandlers = {
    'backend.prepare': (e) => {
      void (async () => {
        try {
          await tokens.reserveCall()
          const request = { to: e.to, idempotency_key: e.idempotencyKey, ...(e.lineId ? { line_id: e.lineId } : {}) }
          let res
          try {
            res = await callsApi.prepare(request)
          } catch (err) {
            // A used-up or expired dialer token: mint a new one and try once more with the same key.
            if (!(err instanceof BackendError) || (err.code !== 'token_call_limit' && err.code !== 'token_expired')) throw err
            if (err.code === 'token_expired') tokens.markReleased()
            tokens.exhaustCallBudget()
            await tokens.reserveCall()
            res = await callsApi.prepare(request)
          }
          if (res.allowance) setAllowance(res.allowance)
          dispatchCall(e.callRef, { type: 'prepared', callRef: e.callRef, attemptId: res.attemptId, lineId: res.lineId, lineNumber: res.lineNumber, contactName: res.contactName })
        } catch (err) {
          const be = asBackend(err)
          prepareErrors.set(e.callRef, be)
          if (be.code === 'call_limit_reached') {
            const a = be.detail?.['allowance']
            emitDialer({ name: 'limitReached', allowance: (a as CallAllowance | undefined) ?? allowance, error: engineError(be) })
          }
          dispatchCall(e.callRef, { type: 'prepareFailed', callRef: e.callRef, error: errorInfo(be.code) })
        }
      })()
    },
    'backend.callDetails': (e) => {
      const target = 'callId' in e.target ? { callId: e.target.callId } : { attemptId: e.target.attemptId }
      // One lookup per call at a time (ringing and open may both ask for an outbound call's id).
      if (detailsInFlight.has(e.callRef)) return
      detailsInFlight.add(e.callRef)
      void callsApi.callDetails(target, callScope(e.callRef)).then((res) => {
        detailsInFlight.delete(e.callRef)
        if (!res) return
        dispatchCall(e.callRef, {
          type: 'details', callRef: e.callRef, ...('callId' in target ? { callId: target.callId } : { attemptId: target.attemptId }),
          detailsCallId: res.id, lineId: res.lineId, lineNumber: res.lineNumber, contactName: res.contactName,
        })
      })
    },
    'backend.answered': (e) => callsApi.answered(e.callId, callScope(e.callRef)),
    'backend.outcome': (e) => {
      void callsApi.outcome(e.callId, callScope(e.callRef)).then((outcome) => {
        dispatchCall(e.callRef, { type: 'outcome', callRef: e.callRef, callId: e.callId, outcome })
      })
    },
    'backend.end': (e) => callsApi.end(wireTarget(e.target)),
    'token.refresh': (e) => {
      if (e.reason === 'start') {
        void (async () => {
          const stored = platform.storage?.get('ibubbl.dialer.session_id') ?? null
          if (stored && channel) {
            channel.post({ type: 'who', sessionId: stored })
            await new Promise<void>((resolve) => registeredTimer(registry, (f, t) => scheduler.setTimeout(f, t), DIALER_SCOPE, resolve, DUPLICATE_TAB_PROBE_MS))
          }
          tokens.start()
        })()
        return
      }
      const map: Record<string, RefreshReason> = { rejected: 'rejected', expiring: 'expiring', online: 'online', wall_clock: 'wall_clock', reconnect: 'reconnect', restart: 'restart', lapsed: 'lapsed' }
      tokens.refresh(map[e.reason] ?? 'expiring')
    },
    'transport.register': () => {
      void (async () => {
        try {
          const t = await ensureTransport()
          const token = tokens.voiceToken()
          // Stopped (e.g. the microphone was refused) or destroyed while the transport loaded: register nothing.
          if (!token || engineDestroyed || !['starting', 'ready', 'refreshing', 'degraded'].includes(dialer.status)) return
          await t.register(token, { closeProtection: options.closeProtection, debugLog: options.debugLog })
          applyRingtone(t.audio, options.playIncomingRingtone)
        } catch (err) {
          log.warn('dialer.error', { code: 'connection_failed', source: 'register', error: err })
          dispatchDialer({ type: 'registrationFailed' })
        }
      })()
    },
    'transport.unregister': () => transport?.unregister(),
    'transport.updateToken': () => {
      const token = tokens.voiceToken()
      if (token && transport) transport.updateToken(token)
    },
    'transport.destroy': () => transport?.destroy(),
    'transport.connect': (e) => {
      if (!transport) {
        queue.push({ kind: 'call', callRef: e.callRef, event: { type: 'error', callRef: e.callRef, code: 'connection_failed', closed: true } })
        return
      }
      bind(e.callRef, transport.connect({ attemptId: e.attemptId, to: e.to }))
    },
    'transport.accept': (e) => calls.get(e.callRef)?.handle?.accept(),
    'transport.ignore': (e) => calls.get(e.callRef)?.handle?.ignore(),
    'transport.disconnect': (e) => calls.get(e.callRef)?.handle?.disconnect(),
    'transport.mute': (e) => calls.get(e.callRef)?.handle?.mute(e.muted),
    'transport.digits': (e) => calls.get(e.callRef)?.handle?.sendDigits(e.digits),
    'media.release': (e) => {
      if (e.callRef) calls.get(e.callRef)?.handle?.releaseMedia()
      else for (const c of calls.values()) c.handle?.releaseMedia()
    },
    'timer.start': (e) => {
      const key = timerKey(e.scope, e.name)
      timers.get(key)?.()
      const scope = e.scope === 'dialer' ? DIALER_SCOPE : callScope(e.scope)
      const ms = e.jitter ? jittered(e.ms, platform.random) : e.ms
      const cancel = registeredTimer(registry, (f, t) => scheduler.setTimeout(f, t), scope, () => {
        timers.delete(key)
        if (e.scope === 'dialer') {
          dispatchDialer({ type: e.name === 'registrationStable' ? 'registrationStable' : 'reregisterDue' })
        } else {
          dispatchCall(e.scope, { type: e.name as Exclude<TimerName, 'reregister' | 'registrationStable'>, callRef: e.scope })
        }
      }, ms)
      timers.set(key, cancel)
    },
    'timer.cancel': (e) => {
      const key = timerKey(e.scope, e.name)
      timers.get(key)?.()
      timers.delete(key)
    },
    'emit': (e) => {
      if (e.target === 'dialer') {
        // A token refusal (or the failed microphone): its error events carry the backend's sentence, status,
        // request id and detail, the same as the rejection of call(). Only this job's failure, never an older one.
        const ev = e.event
        const failed = (ev.name === 'error' || ev.name === 'tokenRefreshFailed') && emitFailure && emitFailure.code === ev.error.code ? emitFailure : null
        outbox.push({ target: 'dialer', event: ev, error: failed ? engineError(failed) : null })
        return
      }
      const m = calls.get(e.callRef)?.model ?? recent.get(e.callRef)
      const durationS = e.event.name === 'closed' && m?.openedAt != null ? Math.max(0, Math.round((clock.now() - m.openedAt) / 1000)) : null
      if (e.event.name === 'error') log.warn('call.error', { call_ref: e.callRef, code: e.event.error.code })
      // A refused prepare: the call's error and closed carry the backend's sentence (live test F11). This runs
      // inside the transition, before settlePending() takes the prepare error away.
      const info = e.event.name === 'error' ? e.event.error : e.event.name === 'closed' ? e.event.error : null
      const refused = info ? prepareErrors.get(e.callRef) : undefined
      const error = refused && info && refused.code === info.code ? engineError(refused) : null
      outbox.push({ target: 'call', callRef: e.callRef, event: e.event, durationS, error })
    },
    'beacon.end': (e) => {
      const c = tokens.credential()
      if (c) beacons.endCall(c, wireTarget(e.target))
    },
    'beacon.releaseToken': () => {
      const c = tokens.credential()
      if (!c) return
      beacons.releaseToken(c)
      tokens.markReleased()
    },
  }
  const executor: EffectExecutor = createEffectExecutor(handlers, log)

  // Load the voice transport now, so start()'s click can create and resume its AudioContext synchronously
  // (a Dialer only exists in a browser: browserPlatform() refuses anywhere else).
  void ensureTransport().catch(() => {})

  const waitReady = (): Promise<void> => {
    if (dialer.status === 'ready' || dialer.status === 'refreshing') return Promise.resolve()
    return new Promise((resolve, reject) => readyWaiters.push({ resolve, reject }))
  }

  const invalid = (message: string): EngineFailure => engineError('invalid_state', message)

  // ---- the Engine ---------------------------------------------------------------------------
  return {
    log,
    async start() {
      if (dialer.status === 'destroyed') throw invalid('This dialer was destroyed.')
      if (dialer.status === 'ready' || dialer.status === 'refreshing' || dialer.status === 'degraded') return
      // Inside the click, synchronously: audio unlock and the microphone request.
      const unlocking = audio.unlock()
      const probe = probeMicrophone(platform.mediaDevices, registry, DIALER_SCOPE)
      if (dialer.status === 'idle' || dialer.status === 'stopped') {
        lastFailure = null
        dispatchDialer({ type: 'start' })
      }
      const ready = waitReady()
      // The click may have created the shared AudioContext: watch it from now on.
      watchAudio()
      const mic = await probe
      void unlocking.then(() => publishOutsideDrain())
      if (!mic.ok) {
        const err = engineError('microphone_unavailable', `The microphone could not be used (${mic.detail}).`)
        lastFailure = new BackendError('microphone_unavailable', err.message)
        dispatchDialer({ type: 'startFailed', error: errorInfo('microphone_unavailable') }, lastFailure)
        ready.catch(() => {})
        throw engineError('microphone_unavailable', err.message, { detail: mic.detail })
      }
      // A transport that loaded only now still gets its context resumed (best effort).
      void ensureTransport().then(() => audio.unlock()).then(() => {
        watchAudio()
        publishOutsideDrain()
      }).catch(() => {})
      await ready
    },

    call(to, opts) {
      if (!(dialer.status === 'ready' || dialer.status === 'refreshing' || dialer.status === 'degraded')) {
        return Promise.reject(invalid('Call dialer.start() first and wait for it.'))
      }
      if (activeEntry()) return Promise.reject(invalid('A call is already active on this dialer.'))
      // The voice SDK's connect() silently ignores ringing calls (device.js connect): answer or ignore them first.
      if ([...calls.values()].some((c) => c.model.status === 'incoming')) return Promise.reject(invalid('A call is ringing: accept() or ignore() it before placing a call.'))
      const callRef = newCallRef(platform.random)
      const idempotencyKey = opts.idempotencyKey ?? `ik_${newCallRef(platform.random).slice(2)}${newCallRef(platform.random).slice(2)}`
      const promise = new Promise<string>((resolve, reject) => pendingCalls.set(callRef, { resolve, reject }))
      const { state, effects } = startOutboundCall({ callRef, to, lineId: opts.lineId, idempotencyKey })
      calls.set(callRef, { model: state, handle: null })
      draining = true
      try {
        for (const eff of effects) executor.execute(eff)
        while (queue.length > 0) run(queue.shift() as Job)
      } finally {
        draining = false
      }
      afterDrain()
      return promise
    },

    command(callRef, command) {
      if (!calls.has(callRef)) {
        if (command.type === 'hangup') return
        throw invalid(`The call is over: ${command.type}() does nothing now.`)
      }
      const outcome = dispatchCall(callRef, command)
      if (outcome === 'invalid_state') throw invalid(`${command.type}() doesn't fit the call's state (${calls.get(callRef)?.model.status ?? 'closed'}).`)
    },

    async reconnect() {
      const outcome = dispatchDialer({ type: 'reconnect' })
      if (outcome === 'invalid_state') throw invalid('reconnect() works after the dialer started.')
      await waitReady()
    },

    async destroy() {
      if (dialer.status === 'destroyed') return
      engineDestroyed = true
      destroyNow()
      tokens.dispose()
      registry.disposeAll()
      timers.clear()
      publishOutsideDrain()
      await Promise.resolve()
    },

    async enableAudio() {
      const unlocking = audio.unlock()
      watchAudio()
      await unlocking
      publishOutsideDrain()
      return audio.playable()
    },

    async conversationLineFor(to) {
      try {
        return await callsApi.linesFor(to)
      } catch (err) {
        throw engineError(asBackend(err))
      }
    },

    async endLiveCall(callId) {
      try {
        await callsApi.endLive(callId)
      } catch (err) {
        throw engineError(asBackend(err))
      } finally {
        refreshLiveCalls()
      }
    },

    devices: () => devices.list(),
    async setInputDevice(id) {
      try {
        await devices.setInput(id)
      } catch {
        throw invalid('Microphone selection works after start().')
      }
    },
    async setOutputDevice(id) {
      try {
        await devices.setOutput(id)
      } catch {
        throw invalid('Speaker selection needs start() and a browser that supports it.')
      }
    },

    getSnapshot: () => store.get(),
    subscribe: (listener) => store.subscribe(listener),
    callSnapshot(callRef) {
      const m = calls.get(callRef)?.model ?? recent.get(callRef)
      return m ? callSnapshot(m) : null
    },
    onEvent(next) {
      sink = next
    },
    handledEffectKinds: () => executor.handledKinds(),
  }

  /** destroy(), synchronously: the dialer row's local ignores and warning first (R7-1), then every call
   *  closes (teardown), then the dialer's own teardown. Never blocked or delayed. */
  function destroyNow() {
    const ringing = [...calls.values()].filter((c) => c.model.status === 'incoming').map((c) => c.model.callRef)
    if (ringing.length > 0) {
      log.warn('dialer.warning', { warning: DESTROY_WHILE_RINGING, ringing: ringing.length })
      consoleWarnOnce(DESTROY_WHILE_RINGING, DESTROY_WHILE_RINGING_MESSAGE)
    }
    const before = dialer.status
    const d = transitionDialer(dialer, { type: 'destroy', ringing })
    dialer = d.state
    const isPre = (e: Effect) => e.kind === 'transport.ignore' || (e.kind === 'emit' && e.target === 'dialer' && e.event.name === 'warning')
    draining = true
    const closedRefs: string[] = []
    try {
      for (const e of d.effects.filter(isPre)) executor.execute(e)
      const effects: Effect[] = []
      for (const [ref, entry] of calls) {
        const r = transitionCall(entry.model, { type: 'teardown' })
        if (r.outcome !== 'applied') continue
        entry.model = r.state
        effects.push(...r.effects)
        if (r.state.status === 'closed') closedRefs.push(ref)
      }
      for (const { e } of effects.map((e, i) => ({ e, i })).sort((a, b) => pageCloseOrder(a.e) - pageCloseOrder(b.e) || a.i - b.i)) executor.execute(e)
      for (const ref of closedRefs) finalize(ref)
      for (const e of d.effects.filter((x) => !isPre(x))) executor.execute(e)
      while (queue.length > 0) run(queue.shift() as Job)
    } finally {
      draining = false
    }
    if (before !== dialer.status) onDialerStatus(before)
    afterDrain()
  }
}
