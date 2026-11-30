// The call state machine's model, events and transition table (plan §6A).
// Pure: no clock, no timers, no I/O. Every (state, event) cell is either a
// handler, 'ignored' (a late/duplicate event: same state object back, no
// effects, counted by the engine) or 'invalid_state' (a user command that
// doesn't fit: the API throws DialerError invalid_state). A handler may
// still decline (return null) when the event changes nothing; that counts
// as ignored too.
//
// Guarantees, each pinned by a test: exactly one `closed` per call with one
// reason; `accepted` only for →open from ringing/accepting; `reconnected`
// only for a shown reconnecting→open (a blip under RECONNECT_GRACE_MS shows
// neither); an error never ends an answered call unless
// the transport says it closed it (B4); a ringing inbound call is never
// rejected, only ignored (#455/#473); page close runs synchronously.

import { CALL_SIGNALING_HOLD_MS, errorInfo, RING_OUTCOME_DEADLINE_MS } from '@ibubbl/dialer-protocol'
import type { CallDirection, CallState, CloseReason, DialerErrorCode, DialerErrorInfo } from '@ibubbl/dialer-protocol'
import type { CallPublicEvent, Effect, EndTargetRef } from './effects.js'
import { project } from './project.js'
import type { CallStatus } from './project.js'

/** No audio this long after a call opened → a `no_audio` warning. */
export const AUDIO_DEADLINE_MS = 10_000
/** An accept() the transport never confirms (no 'accept') fails after this long. */
export const ACCEPT_DEADLINE_MS = 15_000
/** A hang-up the transport never confirms closes anyway after this long. */
export const CLOSE_DEADLINE_MS = 5_000
/** The voice service ends a call that stays reconnecting past its 30 s hold;
 *  this backstop closes it ourselves a little later. */
export const HOLD_DEADLINE_MS = CALL_SIGNALING_HOLD_MS + 5_000
/** A reconnect that recovers within this long is not shown (live test F7: Safari flapped
 *  reconnecting → reconnected within 140 ms): `reconnecting` goes out only once it lasts. */
export const RECONNECT_GRACE_MS = 250
/** The SDK's own warning when no audio arrived. */
export const NO_AUDIO_WARNING = 'no_audio'

/** One call, as the state machine sees it. Immutable: a transition returns a new object or the same one. */
export type CallModel = {
  readonly status: CallStatus
  /** The SDK's per-call id (c_ + 16 hex). */
  readonly callRef: string
  readonly direction: CallDirection
  readonly remoteNumber: string
  readonly attemptId: string | null
  /** The backend's calls.id. */
  readonly callId: string | null
  readonly lineId: string | null
  readonly lineNumber: string | null
  readonly contactName: string | null
  /** The public state last emitted. */
  readonly lastPublic: CallState
  readonly opened: boolean
  readonly openedAt: number | null
  readonly muted: boolean
  readonly earlyMedia: boolean
  readonly audioSeen: boolean
  readonly warnings: readonly string[]
  /** The reason a hang-up in flight will close with. */
  readonly pendingReason: CloseReason | null
  readonly closeReason: CloseReason | null
  readonly closeError: DialerErrorInfo | null
  /** A /calls/end was asked for already (once per call). */
  readonly endRequested: boolean
}

type Ids = { readonly callRef: string; readonly attemptId?: string | null; readonly callId?: string | null }

/** User commands (wrong state → invalid_state, except hangup's no-op). */
export type UserCallEvent =
  | { readonly type: 'accept' }
  | { readonly type: 'ignore' }
  | { readonly type: 'hangup' }
  | { readonly type: 'mute'; readonly muted: boolean }
  | { readonly type: 'sendDigits'; readonly digits: string }

/** Every call event. Non-user events carry their ids; a mismatch is stale. */
export type CallEvent =
  | UserCallEvent
  // transport
  | ({ readonly type: 'ringing'; readonly earlyMedia: boolean } & Ids)
  | ({ readonly type: 'accepted'; readonly at: number } & Ids)
  | ({ readonly type: 'reconnecting' } & Ids)
  | ({ readonly type: 'reconnected' } & Ids)
  | ({ readonly type: 'disconnected'; readonly cause: 'remote' | 'busy' | 'no_answer' | 'failed'; readonly code?: DialerErrorCode | undefined } & Ids)
  | ({ readonly type: 'cancelled' } & Ids)
  | ({ readonly type: 'rejected' } & Ids)
  | ({ readonly type: 'error'; readonly code: DialerErrorCode; readonly closed: boolean } & Ids)
  | ({ readonly type: 'transportClosed' } & Ids)
  | ({ readonly type: 'audioArrived' } & Ids)
  | ({ readonly type: 'warning'; readonly name: string } & Ids)
  | ({ readonly type: 'warningCleared'; readonly name: string } & Ids)
  | ({ readonly type: 'muted'; readonly muted: boolean } & Ids)
  // backend
  | ({ readonly type: 'prepared'; readonly attemptId: string; readonly lineId: string | null; readonly lineNumber: string | null; readonly contactName: string | null } & Ids)
  | ({ readonly type: 'prepareFailed'; readonly error: DialerErrorInfo } & Ids)
  | ({ readonly type: 'details'; readonly detailsCallId: string | null; readonly lineId: string | null; readonly lineNumber: string | null; readonly contactName: string | null } & Ids)
  | ({ readonly type: 'outcome'; readonly outcome: 'answered_elsewhere' | 'missed' | 'cancelled' | 'ringing' | 'unknown' } & Ids)
  // timers
  | ({ readonly type: 'outcomeDeadline' } & Ids)
  | ({ readonly type: 'audioDeadline' } & Ids)
  | ({ readonly type: 'holdDeadline' } & Ids)
  | ({ readonly type: 'closeDeadline' } & Ids)
  | ({ readonly type: 'acceptDeadline' } & Ids)
  | ({ readonly type: 'reconnectGrace' } & Ids)
  // lifecycle
  | { readonly type: 'pagehide' }
  /** destroy(): like pagehide, but a ringing call's local ignore is the dialer machine's (R7-1). */
  | { readonly type: 'teardown' }

/** A call event's type. */
export type CallEventType = CallEvent['type']

/** Every call event type. */
export const CALL_EVENT_TYPES: readonly CallEventType[] = [
  'accept', 'ignore', 'hangup', 'mute', 'sendDigits',
  'ringing', 'accepted', 'reconnecting', 'reconnected', 'disconnected', 'cancelled', 'rejected', 'error', 'transportClosed',
  'audioArrived', 'warning', 'warningCleared', 'muted',
  'prepared', 'prepareFailed', 'details', 'outcome',
  'outcomeDeadline', 'audioDeadline', 'holdDeadline', 'closeDeadline', 'acceptDeadline', 'reconnectGrace',
  'pagehide', 'teardown',
]

/** Where an event comes from (the source decides how "invalid" is reported). */
export type CallEventSource = 'user' | 'transport' | 'backend' | 'timer' | 'lifecycle'

/** Each event type's source. */
export const CALL_EVENT_SOURCE: { readonly [T in CallEventType]: CallEventSource } = {
  accept: 'user', ignore: 'user', hangup: 'user', mute: 'user', sendDigits: 'user',
  ringing: 'transport', accepted: 'transport', reconnecting: 'transport', reconnected: 'transport', disconnected: 'transport',
  cancelled: 'transport', rejected: 'transport', error: 'transport', transportClosed: 'transport', audioArrived: 'transport',
  warning: 'transport', warningCleared: 'transport', muted: 'transport',
  prepared: 'backend', prepareFailed: 'backend', details: 'backend', outcome: 'backend',
  outcomeDeadline: 'timer', audioDeadline: 'timer', holdDeadline: 'timer', closeDeadline: 'timer', acceptDeadline: 'timer', reconnectGrace: 'timer',
  pagehide: 'lifecycle', teardown: 'lifecycle',
}

/** A transition's result before the outcome is attached. */
export type Step = { readonly state: CallModel; readonly effects: readonly Effect[] }

type EventOf<T extends CallEventType> = Extract<CallEvent, { type: T }>
type Handler<T extends CallEventType> = (m: CallModel, e: EventOf<T>) => Step | null

/** One cell of the table. */
export type Cell<T extends CallEventType> = Handler<T> | 'ignored' | 'invalid_state'

/** The table: every state × every event. */
export type CallTable = { readonly [S in CallStatus]: { readonly [T in CallEventType]: Cell<T> } }

// ---------------------------------------------------------------------------
// Helpers (pure)
// ---------------------------------------------------------------------------

const emit = (m: CallModel, event: CallPublicEvent): Effect => ({ kind: 'emit', target: 'call', callRef: m.callRef, event })
type CallTimer = 'outcomeDeadline' | 'audioDeadline' | 'holdDeadline' | 'closeDeadline' | 'acceptDeadline' | 'reconnectGrace'
const timerStart = (m: CallModel, name: CallTimer, ms: number): Effect =>
  ({ kind: 'timer.start', scope: m.callRef, name, ms, jitter: false })
const timerCancel = (m: CallModel, name: CallTimer): Effect =>
  ({ kind: 'timer.cancel', scope: m.callRef, name })

/** What /calls/end targets. Backend #165: `{call_id}` matches inbound calls only, so an outbound call is
 *  always ended by its attempt (even once its call id is known); an inbound call needs its call id. */
export function endTarget(m: CallModel): EndTargetRef | null {
  if (m.direction === 'outbound') return m.attemptId ? { attemptId: m.attemptId } : null
  return m.callId ? { callId: m.callId } : null
}

/** The /calls/end effect, once per call; never for an inbound call that wasn't answered here
 *  (its end would end the winner's call). */
function backendEnd(m: CallModel): { patch: Partial<CallModel>; effects: Effect[] } {
  const target = endTarget(m)
  if (m.endRequested || !target || (m.direction === 'inbound' && !m.opened)) return { patch: {}, effects: [] }
  return { patch: { endRequested: true }, effects: [{ kind: 'backend.end', callRef: m.callRef, target }] }
}

function beaconEnd(m: CallModel): Effect[] {
  const target = endTarget(m)
  if (!target || (m.direction === 'inbound' && !m.opened)) return []
  return [{ kind: 'beacon.end', callRef: m.callRef, target }]
}

/** A move to another internal state, emitting `state` when the public state changes. */
function moveTo(m: CallModel, status: CallStatus, patch: Partial<CallModel> = {}, effects: Effect[] = [], after: Effect[] = []): Step {
  const pub = project(status, m.lastPublic)
  const changed = pub !== m.lastPublic
  const state: CallModel = { ...m, ...patch, status, lastPublic: pub }
  const out = [...effects]
  if (changed) out.push(emit(state, { name: 'state', state: pub, previous: m.lastPublic }))
  out.push(...after)
  return { state, effects: out }
}

/** The one way to close a call: one `closed`, with one reason. */
function close(m: CallModel, reason: CloseReason, error: DialerErrorInfo | null, before: Effect[] = [], patch: Partial<CallModel> = {}): Step {
  const state: CallModel = { ...m, ...patch, status: 'closed', lastPublic: 'closed', closeReason: reason, closeError: error, pendingReason: null }
  return {
    state,
    effects: [
      ...before,
      { kind: 'media.release', callRef: m.callRef },
      emit(state, { name: 'state', state: 'closed', previous: m.lastPublic }),
      emit(state, { name: 'closed', reason, error }),
    ],
  }
}

/** Close with the /calls/end effect folded in. */
function closeAndEnd(m: CallModel, reason: CloseReason, error: DialerErrorInfo | null, before: Effect[] = []): Step {
  const end = backendEnd(m)
  return close(m, reason, error, [...before, ...end.effects], end.patch)
}

/** The close reason a transport disconnect proves. */
export function reasonFor(m: CallModel, cause: 'remote' | 'busy' | 'no_answer' | 'failed', code?: DialerErrorCode): { reason: CloseReason; error: DialerErrorInfo | null } {
  if (cause === 'failed') return { reason: 'failed', error: errorInfo(code ?? 'call_failed') }
  if (m.opened) return { reason: 'completed', error: null }
  if (m.direction === 'outbound') return { reason: cause === 'busy' ? 'busy' : 'no_answer', error: null }
  return { reason: 'not_answered_here', error: null }
}

const OUTCOME_REASON = {
  answered_elsewhere: 'answered_elsewhere',
  missed: 'missed',
  cancelled: 'cancelled',
  ringing: 'not_answered_here',
  unknown: 'not_answered_here',
} as const

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const H = {
  // ---- outbound ----------------------------------------------------------
  prepared: (m: CallModel, e: EventOf<'prepared'>): Step =>
    moveTo(m, 'connecting', { attemptId: e.attemptId, lineId: e.lineId, lineNumber: e.lineNumber, contactName: e.contactName }, [
      { kind: 'transport.connect', callRef: m.callRef, attemptId: e.attemptId, to: m.remoteNumber },
    ]),
  prepareFailed: (m: CallModel, e: EventOf<'prepareFailed'>): Step => close(m, 'failed', e.error, [emit(m, { name: 'error', error: e.error })]),
  closeCancelled: (m: CallModel): Step => close(m, 'cancelled', null),
  hangupOutboundPending: (m: CallModel): Step => {
    const end = backendEnd(m)
    return moveTo(m, 'closing', { ...end.patch, pendingReason: 'cancelled' }, [
      { kind: 'transport.disconnect', callRef: m.callRef }, ...end.effects, timerStart(m, 'closeDeadline', CLOSE_DEADLINE_MS),
    ])
  },
  ringing: (m: CallModel, e: EventOf<'ringing'>): Step =>
    moveTo(m, 'ringing', { earlyMedia: e.earlyMedia }, [], m.attemptId && !m.callId
      ? [{ kind: 'backend.callDetails', callRef: m.callRef, target: { attemptId: m.attemptId } }]
      : []),
  // Answered. If the call's id is still unknown (no ringing, or its lookup found nothing yet), ask again (F10).
  acceptedOutbound: (m: CallModel, e: EventOf<'accepted'>): Step =>
    moveTo(m, 'open', { opened: true, openedAt: e.at }, [], [
      emit(m, { name: 'accepted' }),
      timerStart(m, 'audioDeadline', AUDIO_DEADLINE_MS),
      ...(m.attemptId && !m.callId ? [{ kind: 'backend.callDetails', callRef: m.callRef, target: { attemptId: m.attemptId } } as const] : []),
    ]),
  disconnected: (m: CallModel, e: EventOf<'disconnected'>): Step => {
    const { reason, error } = reasonFor(m, e.cause, e.code)
    return closeAndEnd(m, reason, error, error ? [emit(m, { name: 'error', error })] : [])
  },
  // connecting / ringing only: never opened, so the callee never answered.
  outboundGone: (m: CallModel): Step => closeAndEnd(m, 'no_answer', null),
  errorPreOpen: (m: CallModel, e: EventOf<'error'>): Step => {
    const info = errorInfo(e.code)
    // closed: the transport already closed it ('end'); else it is stuck: give up and disconnect it.
    return closeAndEnd(m, 'failed', info, e.closed
      ? [emit(m, { name: 'error', error: info })]
      : [emit(m, { name: 'error', error: info }), { kind: 'transport.disconnect', callRef: m.callRef }])
  },
  errorOpen: (m: CallModel, e: EventOf<'error'>): Step => {
    const info = errorInfo(e.code)
    // B4: an error never ends an answered call; only a transport that closed it does.
    if (e.closed) return closeAndEnd(m, 'failed', info, [emit(m, { name: 'error', error: info })])
    return { state: m, effects: [emit(m, { name: 'error', error: info })] }
  },
  errorOnly: (m: CallModel, e: EventOf<'error'>): Step => ({ state: m, effects: [emit(m, { name: 'error', error: errorInfo(e.code) })] }),
  transportClosedPreOpen: (m: CallModel): Step => {
    const info = errorInfo('connection_failed')
    return closeAndEnd(m, 'failed', info, [emit(m, { name: 'error', error: info })])
  },
  warning: (m: CallModel, e: EventOf<'warning'>): Step | null =>
    m.warnings.includes(e.name) ? null : { state: { ...m, warnings: [...m.warnings, e.name] }, effects: [emit(m, { name: 'warning', warning: e.name })] },
  warningCleared: (m: CallModel, e: EventOf<'warningCleared'>): Step | null =>
    !m.warnings.includes(e.name) ? null : { state: { ...m, warnings: m.warnings.filter((w) => w !== e.name) }, effects: [emit(m, { name: 'warningCleared', warning: e.name })] },
  muted: (m: CallModel, e: EventOf<'muted'>): Step | null =>
    m.muted === e.muted ? null : { state: { ...m, muted: e.muted }, effects: [emit(m, { name: 'mute', muted: e.muted })] },
  details: (m: CallModel, e: EventOf<'details'>): Step | null => {
    const patch: { -readonly [K in keyof CallModel]?: CallModel[K] } = {}
    if (!m.callId && e.detailsCallId) patch.callId = e.detailsCallId
    if (e.lineId !== null && e.lineId !== m.lineId) patch.lineId = e.lineId
    if (e.lineNumber !== null && e.lineNumber !== m.lineNumber) patch.lineNumber = e.lineNumber
    if (e.contactName !== null && e.contactName !== m.contactName) patch.contactName = e.contactName
    return Object.keys(patch).length === 0 ? null : { state: { ...m, ...patch }, effects: [] }
  },
  pagehideOutboundPending: (m: CallModel): Step => close(m, 'cancelled', null, [{ kind: 'transport.disconnect', callRef: m.callRef }, ...beaconEnd(m)]),

  // ---- answered --------------------------------------------------------------
  mute: (m: CallModel, e: EventOf<'mute'>): Step | null =>
    m.muted === e.muted ? null : { state: m, effects: [{ kind: 'transport.mute', callRef: m.callRef, muted: e.muted }] },
  sendDigits: (m: CallModel, e: EventOf<'sendDigits'>): Step => ({ state: m, effects: [{ kind: 'transport.digits', callRef: m.callRef, digits: e.digits }] }),
  hangupAnswered: (m: CallModel): Step => {
    const end = backendEnd(m)
    return moveTo(m, 'closing', { ...end.patch, pendingReason: 'completed' }, [
      { kind: 'transport.disconnect', callRef: m.callRef }, ...end.effects, timerStart(m, 'closeDeadline', CLOSE_DEADLINE_MS),
    ])
  },
  // F7: reconnecting is shown only once it lasts RECONNECT_GRACE_MS; until then the public state stays open.
  reconnecting: (m: CallModel): Step => ({
    state: { ...m, status: 'reconnecting' },
    effects: [timerStart(m, 'holdDeadline', HOLD_DEADLINE_MS), timerStart(m, 'reconnectGrace', RECONNECT_GRACE_MS)],
  }),
  reconnectGrace: (m: CallModel): Step | null =>
    m.lastPublic === 'reconnecting' ? null : moveTo(m, 'reconnecting', {}, [], [emit(m, { name: 'reconnecting' })]),
  reconnected: (m: CallModel): Step =>
    m.lastPublic === 'reconnecting'
      ? moveTo(m, 'open', {}, [timerCancel(m, 'holdDeadline')], [emit(m, { name: 'reconnected' })])
      // A blip nobody saw: back to open without a word.
      : { state: { ...m, status: 'open' }, effects: [timerCancel(m, 'holdDeadline'), timerCancel(m, 'reconnectGrace')] },
  holdDeadline: (m: CallModel): Step => {
    const info = errorInfo('connection_failed')
    return closeAndEnd(m, 'failed', info, [emit(m, { name: 'error', error: info }), { kind: 'transport.disconnect', callRef: m.callRef }])
  },
  // Audio is flowing: cancel the deadline, and clear no_audio if it was raised before audio came (F11).
  audioArrived: (m: CallModel): Step | null => {
    if (m.audioSeen) return null
    const warned = m.warnings.includes(NO_AUDIO_WARNING)
    return {
      state: { ...m, audioSeen: true, warnings: warned ? m.warnings.filter((w) => w !== NO_AUDIO_WARNING) : m.warnings },
      effects: [timerCancel(m, 'audioDeadline'), ...(warned ? [emit(m, { name: 'warningCleared', warning: NO_AUDIO_WARNING })] : [])],
    }
  },
  audioDeadline: (m: CallModel): Step | null =>
    m.audioSeen || m.warnings.includes(NO_AUDIO_WARNING)
      ? null
      : { state: { ...m, warnings: [...m.warnings, NO_AUDIO_WARNING] }, effects: [emit(m, { name: 'warning', warning: NO_AUDIO_WARNING })] },
  pagehideAnswered: (m: CallModel): Step => close(m, 'completed', null, beaconEnd(m)),

  // ---- inbound -------------------------------------------------------------------
  accept: (m: CallModel): Step => moveTo(m, 'accepting', {}, [{ kind: 'transport.accept', callRef: m.callRef }, timerStart(m, 'acceptDeadline', ACCEPT_DEADLINE_MS)]),
  ignore: (m: CallModel): Step => close(m, 'rejected', null, [{ kind: 'transport.ignore', callRef: m.callRef }]),
  acceptedInbound: (m: CallModel, e: EventOf<'accepted'>): Step =>
    moveTo(m, 'open', { opened: true, openedAt: e.at }, [timerCancel(m, 'acceptDeadline')], [
      emit(m, { name: 'accepted' }),
      ...(m.callId ? [{ kind: 'backend.answered', callRef: m.callRef, callId: m.callId } as const] : []),
      timerStart(m, 'audioDeadline', AUDIO_DEADLINE_MS),
    ]),
  ringCancelled: (m: CallModel): Step =>
    m.callId
      ? moveTo(m, 'settling', {}, [
          { kind: 'backend.outcome', callRef: m.callRef, callId: m.callId },
          timerStart(m, 'outcomeDeadline', RING_OUTCOME_DEADLINE_MS),
        ])
      : close(m, 'not_answered_here', null),
  ringEnded: (m: CallModel): Step => close(m, 'not_answered_here', null),
  acceptingDisconnected: (m: CallModel, e: EventOf<'disconnected'>): Step => {
    const { reason, error } = reasonFor(m, e.cause, e.code)
    return close(m, reason, error, error ? [emit(m, { name: 'error', error })] : [])
  },
  acceptingTransportClosed: (m: CallModel): Step => {
    const info = errorInfo('connection_failed')
    return close(m, 'failed', info, [emit(m, { name: 'error', error: info })])
  },
  acceptDeadline: (m: CallModel): Step => {
    const info = errorInfo('connection_failed')
    return close(m, 'failed', info, [emit(m, { name: 'error', error: info }), { kind: 'transport.disconnect', callRef: m.callRef }])
  },
  hangupAccepting: (m: CallModel): Step =>
    moveTo(m, 'closing', { pendingReason: 'rejected' }, [
      { kind: 'transport.disconnect', callRef: m.callRef }, timerStart(m, 'closeDeadline', CLOSE_DEADLINE_MS),
    ]),
  pagehideRinging: (m: CallModel): Step => close(m, 'not_answered_here', null, [{ kind: 'transport.ignore', callRef: m.callRef }]),
  // destroy() while ringing: the dialer row already ignored the call locally (R7-1).
  teardownRinging: (m: CallModel): Step => close(m, 'not_answered_here', null),
  pagehideAccepting: (m: CallModel): Step => close(m, 'not_answered_here', null, [{ kind: 'transport.disconnect', callRef: m.callRef }]),

  // ---- settling / closing -----------------------------------------------------------
  outcome: (m: CallModel, e: EventOf<'outcome'>): Step => close(m, OUTCOME_REASON[e.outcome], null, [timerCancel(m, 'outcomeDeadline')]),
  outcomeDeadline: (m: CallModel): Step => close(m, 'not_answered_here', null),
  closingEnded: (m: CallModel): Step => close(m, m.pendingReason ?? 'completed', null, [timerCancel(m, 'closeDeadline')]),
  closeDeadline: (m: CallModel): Step => close(m, m.pendingReason ?? 'completed', null),
  pagehideClosing: (m: CallModel): Step => close(m, m.pendingReason ?? 'completed', null, m.endRequested ? beaconEnd(m) : []),
}

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

const I = 'ignored' as const
const X = 'invalid_state' as const

/** User commands invalid, everything else ignored: each row starts here and names what it handles. */
const BASE = {
  accept: X, ignore: X, hangup: X, mute: X, sendDigits: X,
  ringing: I, accepted: I, reconnecting: I, reconnected: I, disconnected: I, cancelled: I, rejected: I, error: I,
  transportClosed: I, audioArrived: I, warning: I, warningCleared: I, muted: I,
  prepared: I, prepareFailed: I, details: I, outcome: I,
  outcomeDeadline: I, audioDeadline: I, holdDeadline: I, closeDeadline: I, acceptDeadline: I, reconnectGrace: I,
  pagehide: I, teardown: I,
} as const satisfies { readonly [T in CallEventType]: Cell<T> }

/** The call transition table (plan §6A). */
export const CALL_TABLE: CallTable = {
  preparing: {
    ...BASE,
    hangup: H.closeCancelled,
    prepared: H.prepared,
    prepareFailed: H.prepareFailed,
    pagehide: H.closeCancelled,
    teardown: H.closeCancelled,
  },
  connecting: {
    ...BASE,
    hangup: H.hangupOutboundPending,
    ringing: H.ringing,
    accepted: H.acceptedOutbound,
    disconnected: H.disconnected,
    cancelled: H.outboundGone,
    rejected: H.outboundGone,
    error: H.errorPreOpen,
    transportClosed: H.transportClosedPreOpen,
    warning: H.warning,
    warningCleared: H.warningCleared,
    details: H.details,
    pagehide: H.pagehideOutboundPending,
    teardown: H.pagehideOutboundPending,
  },
  ringing: {
    ...BASE,
    hangup: H.hangupOutboundPending,
    accepted: H.acceptedOutbound,
    disconnected: H.disconnected,
    cancelled: H.outboundGone,
    rejected: H.outboundGone,
    error: H.errorPreOpen,
    transportClosed: H.transportClosedPreOpen,
    warning: H.warning,
    warningCleared: H.warningCleared,
    details: H.details,
    pagehide: H.pagehideOutboundPending,
    teardown: H.pagehideOutboundPending,
  },
  open: {
    ...BASE,
    hangup: H.hangupAnswered,
    mute: H.mute,
    sendDigits: H.sendDigits,
    reconnecting: H.reconnecting,
    disconnected: H.disconnected,
    error: H.errorOpen,
    audioArrived: H.audioArrived,
    warning: H.warning,
    warningCleared: H.warningCleared,
    muted: H.muted,
    details: H.details,
    audioDeadline: H.audioDeadline,
    pagehide: H.pagehideAnswered,
    teardown: H.pagehideAnswered,
  },
  reconnecting: {
    ...BASE,
    hangup: H.hangupAnswered,
    reconnected: H.reconnected,
    disconnected: H.disconnected,
    error: H.errorOpen,
    audioArrived: H.audioArrived,
    warning: H.warning,
    warningCleared: H.warningCleared,
    muted: H.muted,
    details: H.details,
    audioDeadline: H.audioDeadline,
    holdDeadline: H.holdDeadline,
    reconnectGrace: H.reconnectGrace,
    pagehide: H.pagehideAnswered,
    teardown: H.pagehideAnswered,
  },
  incoming: {
    ...BASE,
    accept: H.accept,
    ignore: H.ignore,
    // Never a reject for a ringing inbound call (#455/#473): hang-up here declines locally.
    hangup: H.ignore,
    cancelled: H.ringCancelled,
    rejected: H.ringEnded,
    disconnected: H.ringEnded,
    error: H.errorOnly,
    transportClosed: H.ringEnded,
    warning: H.warning,
    warningCleared: H.warningCleared,
    details: H.details,
    pagehide: H.pagehideRinging,
    teardown: H.teardownRinging,
  },
  accepting: {
    ...BASE,
    hangup: H.hangupAccepting,
    accepted: H.acceptedInbound,
    cancelled: H.ringCancelled,
    rejected: H.ringEnded,
    disconnected: H.acceptingDisconnected,
    error: H.errorPreOpen,
    transportClosed: H.acceptingTransportClosed,
    acceptDeadline: H.acceptDeadline,
    warning: H.warning,
    warningCleared: H.warningCleared,
    details: H.details,
    pagehide: H.pagehideAccepting,
    teardown: H.pagehideAccepting,
  },
  settling: {
    ...BASE,
    hangup: I,
    details: H.details,
    outcome: H.outcome,
    outcomeDeadline: H.outcomeDeadline,
    pagehide: H.pagehideRinging,
    teardown: H.teardownRinging,
  },
  closing: {
    ...BASE,
    hangup: I,
    disconnected: H.closingEnded,
    cancelled: H.closingEnded,
    rejected: H.closingEnded,
    transportClosed: H.closingEnded,
    closeDeadline: H.closeDeadline,
    pagehide: H.pagehideClosing,
    teardown: H.pagehideClosing,
  },
  closed: {
    ...BASE,
    hangup: I,
  },
}

/** A new call's model with the defaults filled in. */
export function newCallModel(fields: Pick<CallModel, 'status' | 'callRef' | 'direction' | 'remoteNumber' | 'lastPublic'> & Partial<CallModel>): CallModel {
  return {
    attemptId: null,
    callId: null,
    lineId: null,
    lineNumber: null,
    contactName: null,
    opened: false,
    openedAt: null,
    muted: false,
    earlyMedia: false,
    audioSeen: false,
    warnings: [],
    pendingReason: null,
    closeReason: null,
    closeError: null,
    endRequested: false,
    ...fields,
  }
}
