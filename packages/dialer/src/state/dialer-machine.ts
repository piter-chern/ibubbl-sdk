// The dialer state machine (plan §6A): idle → starting → ready ⇄ refreshing,
// ready → degraded (registration lost / offline) → ready, → stopped (fatal:
// session_ended, dialer_not_enabled, mic denied …), → destroyed (absorbing).
// Pure, table-driven, same guarantees as the call machine.
//
// No re-register loop: after `unregistered` the device re-registers at most
// once (after ~5 s + jitter); dropped again, it stays degraded, warns
// `registration_lost` and waits for reconnect() — so two tabs can't swap a
// registration slot back and forth. Two exceptions register at once: coming
// back online without a registration (F7), and the last call ending while
// online and still unregistered (a register sent during the call that never
// completed).
//
// A registration that lapsed with its voice token while the tab's timers were
// frozen (Safari background tabs, live test F5) is not that case: on wake the
// dialer warns `registration_lost`, goes degraded, refreshes at once and
// registers again with the fresh token — without using the one re-register,
// and never by destroying the device (a ring arriving at that instant, the
// chosen microphone and speaker, the audio watchers all stay).

import { REREGISTER_DELAY_MS } from '@ibubbl/dialer-protocol'
import type { DialerErrorInfo } from '@ibubbl/dialer-protocol'
import type { DialerPublicEvent, Effect, TokenRefreshReason } from './effects.js'

/** The dialer's states. */
export type DialerStatus = 'idle' | 'starting' | 'ready' | 'refreshing' | 'degraded' | 'stopped' | 'destroyed'

/** Every dialer state. */
export const DIALER_STATUSES: readonly DialerStatus[] = ['idle', 'starting', 'ready', 'refreshing', 'degraded', 'stopped', 'destroyed']

/** The dialer, as the state machine sees it. */
export type DialerModel = {
  readonly status: DialerStatus
  readonly hasCredentials: boolean
  readonly registered: boolean
  readonly reregisterUsed: boolean
  /** The one automatic re-register is scheduled (a late timer without it is ignored). */
  readonly reregisterPending: boolean
  /** The device must be destroyed, but a call is live: it waits for the call's end (a call is never cut by a stop). */
  readonly destroyDeferred: boolean
  /** The registration lapsed with the voice token (F5): register with the next fresh token, until `registered`. */
  readonly lapseRecovering: boolean
  /** Warnings raised and not yet cleared. */
  readonly warnings: readonly string[]
  readonly online: boolean
  readonly error: DialerErrorInfo | null
}

/** Every dialer event. */
export type DialerEvent =
  // user
  | { readonly type: 'start' }
  | { readonly type: 'reconnect' }
  /** ringing: the refs of calls in `incoming` (destroying drops their ring from this page only; it rings on elsewhere, R7-1 / lab F6). */
  | { readonly type: 'destroy'; readonly ringing: readonly string[] }
  // tokens
  | { readonly type: 'credentialsReady' }
  | { readonly type: 'refreshStarted' }
  /** callLive: a call is live, so a fatal stop must not destroy the device yet. */
  | { readonly type: 'refreshFailed'; readonly error: DialerErrorInfo; readonly fatal: boolean; readonly retryInMs: number | null; readonly callLive: boolean }
  // transport
  | { readonly type: 'registered' }
  | { readonly type: 'unregistered' }
  | { readonly type: 'registrationFailed' }
  | { readonly type: 'tokenRejected' }
  | { readonly type: 'tokenWillExpire' }
  // media
  | { readonly type: 'startFailed'; readonly error: DialerErrorInfo }
  // platform
  | { readonly type: 'online' }
  | { readonly type: 'offline' }
  | { readonly type: 'wallClockCheck' }
  /** The tab woke (or a refresh ran) after the voice token expired by the wall clock; callLive: a call is live or ringing. */
  | { readonly type: 'registrationLapsed'; readonly callLive: boolean }
  | { readonly type: 'pagehide' }
  | { readonly type: 'pageshowPersisted' }
  // timer
  | { readonly type: 'reregisterDue' }
  /** The registration held REGISTRATION_STABLE_MS: the one automatic re-register is available again. */
  | { readonly type: 'registrationStable' }
  // calls
  /** The last live call ended. */
  | { readonly type: 'callsEnded' }

/** A dialer event's type. */
export type DialerEventType = DialerEvent['type']

/** Every dialer event type. */
export const DIALER_EVENT_TYPES: readonly DialerEventType[] = [
  'start', 'reconnect', 'destroy',
  'credentialsReady', 'refreshStarted', 'refreshFailed',
  'registered', 'unregistered', 'registrationFailed', 'tokenRejected', 'tokenWillExpire',
  'startFailed',
  'online', 'offline', 'wallClockCheck', 'registrationLapsed', 'pagehide', 'pageshowPersisted',
  'reregisterDue', 'registrationStable', 'callsEnded',
]

/** The user commands among them. */
export const DIALER_USER_EVENTS: ReadonlySet<DialerEventType> = new Set(['start', 'reconnect', 'destroy'])

type EventOf<T extends DialerEventType> = Extract<DialerEvent, { type: T }>
type Step = { readonly state: DialerModel; readonly effects: readonly Effect[] }
type Handler<T extends DialerEventType> = (m: DialerModel, e: EventOf<T>) => Step | null
type Cell<T extends DialerEventType> = Handler<T> | 'ignored' | 'invalid_state'

/** The dialer table: every state × every event. */
export type DialerTable = { readonly [S in DialerStatus]: { readonly [T in DialerEventType]: Cell<T> } }

/** A dialer transition's result. */
export type DialerTransition = { readonly state: DialerModel; readonly effects: readonly Effect[]; readonly outcome: 'applied' | 'ignored' | 'invalid_state' }

/** A registration that holds this long re-arms the one automatic re-register. Shorter would let tabs
 *  swap the 10 registration slots back and forth (each re-register drops another tab's). */
export const REGISTRATION_STABLE_MS = 60_000

/** The warning when the device lost its registration for good. */
export const REGISTRATION_LOST = 'registration_lost'
/** The warning when destroy() runs while a call rings: this page can no longer answer it (R7-1). */
export const DESTROY_WHILE_RINGING = 'destroy_while_ringing'

/** The warning while the browser is offline. */
export const OFFLINE = 'offline'

/** The dialer before start(). */
export const INITIAL_DIALER: DialerModel = Object.freeze({
  status: 'idle', hasCredentials: false, registered: false, reregisterUsed: false, reregisterPending: false, destroyDeferred: false, lapseRecovering: false, warnings: [], online: true, error: null,
})

const emit = (event: DialerPublicEvent): Effect => ({ kind: 'emit', target: 'dialer', event })
const refresh = (reason: TokenRefreshReason): Effect => ({ kind: 'token.refresh', reason })

const withWarning = (m: DialerModel, w: string, patch: Partial<DialerModel>, effects: Effect[] = []): Step =>
  m.warnings.includes(w)
    ? { state: { ...m, ...patch }, effects }
    : { state: { ...m, ...patch, warnings: [...m.warnings, w] }, effects: [...effects, emit({ name: 'warning', warning: w })] }

const clearing = (m: DialerModel, patch: Partial<DialerModel>, effects: Effect[] = []): Step => ({
  state: { ...m, ...patch, warnings: [] },
  effects: [...effects, ...m.warnings.map((w) => emit({ name: 'warningCleared', warning: w }))],
})

const H = {
  start: (m: DialerModel): Step => ({ state: { ...INITIAL_DIALER, online: m.online, status: 'starting' }, effects: [refresh('start')] }),
  destroy: (m: DialerModel, e: EventOf<'destroy'>): Step => ({
    state: { ...m, status: 'destroyed', registered: false },
    effects: [
      // R7-1: closing the device's socket drops this page's copy of a shared ring; the 30 s signalling
      // hold keeps it ringing in the other tabs and the dashboard (lab F6). Ignore locally and say so
      // (never block or delay the teardown).
      ...e.ringing.map((callRef) => ({ kind: 'transport.ignore', callRef }) as const),
      ...(e.ringing.length > 0 ? [emit({ name: 'warning', warning: DESTROY_WHILE_RINGING })] : []),
      ...(m.hasCredentials ? [{ kind: 'beacon.releaseToken' } as const] : []),
      { kind: 'transport.destroy' },
      { kind: 'media.release', callRef: null },
      emit({ name: 'destroyed' }),
    ],
  }),
  credentialsReady: (m: DialerModel): Step =>
    m.hasCredentials && !m.lapseRecovering
      ? { state: m, effects: [{ kind: 'transport.updateToken' }] }
      // First credentials, or a lapsed registration: register with them (the device updates its token first).
      : { state: { ...m, hasCredentials: true }, effects: [{ kind: 'transport.register' }] },
  credentialsReadyRefreshing: (m: DialerModel): Step => ({ state: { ...m, status: 'ready' }, effects: [{ kind: 'transport.updateToken' }] }),
  refreshStarted: (m: DialerModel): Step => ({ state: { ...m, status: 'refreshing' }, effects: [] }),
  refreshFailed: (m: DialerModel, e: EventOf<'refreshFailed'>): Step =>
    e.fatal
      ? e.callLive
        // Session revoked mid-call: the call continues, but this tab leaves the shared ring at once
        // (unregister); the device itself goes when the call ends.
        ? { state: { ...m, status: 'stopped', error: e.error, destroyDeferred: true, registered: false }, effects: [{ kind: 'transport.unregister' }, emit({ name: 'error', error: e.error })] }
        : { state: { ...m, status: 'stopped', error: e.error, registered: false }, effects: [{ kind: 'transport.destroy' }, emit({ name: 'error', error: e.error })] }
      : { state: m, effects: [emit({ name: 'tokenRefreshFailed', error: e.error, retryInMs: e.retryInMs })] },
  callsEnded: (m: DialerModel): Step | null =>
    m.destroyDeferred ? { state: { ...m, destroyDeferred: false, registered: false }, effects: [{ kind: 'transport.destroy' }] } : null,
  /** The last live call ended while online but still unregistered (a register sent during the call never
   *  completed, e.g. after going offline mid-call): register now on the same device (no destroy, as F5),
   *  instead of waiting for reconnect(). A lapse recovery registers with its fresh token instead. */
  callsEndedDegraded: (m: DialerModel): Step | null =>
    m.online && !m.registered && !m.lapseRecovering
      ? { state: { ...m, reregisterPending: false }, effects: [{ kind: 'timer.cancel', scope: 'dialer', name: 'reregister' }, { kind: 'transport.register' }] }
      : null,
  registrationStable: (m: DialerModel): Step | null =>
    m.registered && m.reregisterUsed ? { state: { ...m, reregisterUsed: false }, effects: [] } : null,
  startFailed: (m: DialerModel, e: EventOf<'startFailed'>): Step => ({
    state: { ...m, status: 'stopped', error: e.error, registered: false },
    effects: [{ kind: 'transport.destroy' }, emit({ name: 'error', error: e.error })],
  }),
  registeredStarting: (m: DialerModel): Step => ({ state: { ...m, status: 'ready', registered: true }, effects: [emit({ name: 'ready' })] }),
  registeredDegraded: (m: DialerModel): Step => {
    // Re-registered: once it has held a while, the one automatic re-register is available again.
    const stable: Effect[] = m.reregisterUsed ? [{ kind: 'timer.start', scope: 'dialer', name: 'registrationStable', ms: REGISTRATION_STABLE_MS, jitter: false }] : []
    return m.online
      ? clearing(m, { status: 'ready', registered: true, lapseRecovering: false }, stable)
      : { state: { ...m, registered: true, lapseRecovering: false }, effects: stable }
  },
  registrationLost: (m: DialerModel): Step =>
    m.reregisterUsed
      ? withWarning(m, REGISTRATION_LOST, { status: 'degraded', registered: false, lapseRecovering: false }, [{ kind: 'timer.cancel', scope: 'dialer', name: 'registrationStable' }])
      : {
          state: { ...m, status: 'degraded', registered: false, lapseRecovering: false, reregisterUsed: true, reregisterPending: true },
          effects: [{ kind: 'timer.start', scope: 'dialer', name: 'reregister', ms: REREGISTER_DELAY_MS, jitter: true }],
        },
  reregister: (m: DialerModel): Step | null =>
    m.reregisterPending ? { state: { ...m, reregisterPending: false }, effects: [{ kind: 'transport.register' }] } : null,
  reconnect: (m: DialerModel): Step => ({
    state: { ...m, reregisterUsed: false, reregisterPending: false },
    effects: [{ kind: 'timer.cancel', scope: 'dialer', name: 'reregister' }, refresh('reconnect'), { kind: 'transport.register' }],
  }),
  tokenRejected: (m: DialerModel): Step => ({ state: m, effects: [refresh('rejected')] }),
  tokenWillExpire: (m: DialerModel): Step => ({ state: m, effects: [refresh('expiring')] }),
  wallClockCheck: (m: DialerModel): Step => ({ state: m, effects: [refresh('wall_clock')] }),
  registrationLapsed: (m: DialerModel, e: EventOf<'registrationLapsed'>): Step | null => {
    // A live or ringing call: never touch the registration under it; a fresh token is all it needs.
    if (e.callLive) return { state: m, effects: [refresh('lapsed')] }
    // visible + resume + pageshow of one wake: the first one recovers.
    if (m.lapseRecovering) return null
    return withWarning(m, REGISTRATION_LOST, { status: 'degraded', registered: false, lapseRecovering: true, reregisterPending: false }, [
      { kind: 'timer.cancel', scope: 'dialer', name: 'reregister' }, refresh('lapsed'),
    ])
  },
  /** Lost while a lapse recovery runs: the token is fresh again (the engine checked), so register now. */
  unregisteredDegraded: (m: DialerModel): Step =>
    m.lapseRecovering ? { state: m, effects: [{ kind: 'transport.register' }] } : H.registrationLost(m),
  onlineIdle: (m: DialerModel): Step | null => (m.online ? null : { state: { ...m, online: true }, effects: [] }),
  offlineIdle: (m: DialerModel): Step | null => (m.online ? { state: { ...m, online: false }, effects: [] } : null),
  onlineStarting: (m: DialerModel): Step => ({ state: { ...m, online: true }, effects: [refresh('online')] }),
  onlineReady: (m: DialerModel): Step | null => (m.online ? null : { state: { ...m, online: true }, effects: [refresh('online')] }),
  offlineReady: (m: DialerModel): Step => withWarning(m, OFFLINE, { status: 'degraded', online: false }),
  onlineDegraded: (m: DialerModel): Step => {
    const back = m.registered
    const warnings = m.warnings.filter((w) => w !== OFFLINE)
    const cleared = m.warnings.includes(OFFLINE) ? [emit({ name: 'warningCleared', warning: OFFLINE })] : []
    // Back from offline without a registration: register now rather than wait for the re-register timer
    // (Chrome stayed degraded ~20 s after the network returned, live test F7). A lapse recovery registers
    // with its fresh token instead.
    const registerNow = !m.online && !m.registered && !m.lapseRecovering
    return {
      state: { ...m, online: true, warnings, status: back && warnings.length === 0 ? 'ready' : 'degraded', ...(registerNow ? { reregisterPending: false } : {}) },
      effects: [refresh('online'), ...cleared, ...(registerNow ? [{ kind: 'timer.cancel', scope: 'dialer', name: 'reregister' } as const, { kind: 'transport.register' } as const] : [])],
    }
  },
  offlineDegraded: (m: DialerModel): Step | null => (m.online ? withWarning(m, OFFLINE, { online: false }) : null),
  pagehide: (m: DialerModel): Step | null => (m.hasCredentials ? { state: m, effects: [{ kind: 'beacon.releaseToken' }] } : null),
  pageshowPersisted: (m: DialerModel): Step => ({
    state: { ...INITIAL_DIALER, online: m.online, status: 'starting' },
    effects: [{ kind: 'transport.destroy' }, ...m.warnings.map((w) => emit({ name: 'warningCleared', warning: w })), refresh('restart')],
  }),
}

const I = 'ignored' as const
const X = 'invalid_state' as const

const BASE = {
  start: I, reconnect: I, destroy: H.destroy,
  credentialsReady: I, refreshStarted: I, refreshFailed: I,
  registered: I, unregistered: I, registrationFailed: I, tokenRejected: I, tokenWillExpire: I,
  startFailed: I,
  online: I, offline: I, wallClockCheck: I, registrationLapsed: I, pagehide: I, pageshowPersisted: I,
  reregisterDue: I, registrationStable: I, callsEnded: I,
} as const satisfies { readonly [T in DialerEventType]: Cell<T> }

const RUNNING = {
  ...BASE,
  registrationStable: H.registrationStable,
  credentialsReady: H.credentialsReady,
  refreshFailed: H.refreshFailed,
  tokenRejected: H.tokenRejected,
  tokenWillExpire: H.tokenWillExpire,
  wallClockCheck: H.wallClockCheck,
  pagehide: H.pagehide,
  pageshowPersisted: H.pageshowPersisted,
} as const satisfies { readonly [T in DialerEventType]: Cell<T> }

/** The dialer transition table. */
export const DIALER_TABLE: DialerTable = {
  idle: { ...BASE, start: H.start, reconnect: X, online: H.onlineIdle, offline: H.offlineIdle },
  starting: {
    ...RUNNING,
    registered: H.registeredStarting,
    registrationFailed: H.registrationLost,
    startFailed: H.startFailed,
    online: H.onlineStarting,
    offline: H.offlineIdle,
  },
  ready: {
    ...RUNNING,
    registrationLapsed: H.registrationLapsed,
    refreshStarted: H.refreshStarted,
    unregistered: H.registrationLost,
    registrationFailed: H.registrationLost,
    online: H.onlineReady,
    offline: H.offlineReady,
  },
  refreshing: {
    ...RUNNING,
    registrationLapsed: H.registrationLapsed,
    credentialsReady: H.credentialsReadyRefreshing,
    unregistered: H.registrationLost,
    registrationFailed: H.registrationLost,
    online: H.onlineReady,
    offline: H.offlineReady,
  },
  degraded: {
    ...RUNNING,
    reconnect: H.reconnect,
    registrationLapsed: H.registrationLapsed,
    registered: H.registeredDegraded,
    unregistered: H.unregisteredDegraded,
    registrationFailed: H.registrationLost,
    online: H.onlineDegraded,
    offline: H.offlineDegraded,
    reregisterDue: H.reregister,
    callsEnded: H.callsEndedDegraded,
  },
  stopped: { ...BASE, start: H.start, reconnect: X, online: H.onlineIdle, offline: H.offlineIdle, callsEnded: H.callsEnded },
  destroyed: { ...BASE, start: X, reconnect: X, destroy: I },
}

const NO_EFFECTS: readonly Effect[] = Object.freeze([])

/** One step of the dialer machine. */
export function transitionDialer(m: DialerModel, e: DialerEvent): DialerTransition {
  const cell = DIALER_TABLE[m.status][e.type] as Cell<DialerEventType>
  if (cell === 'ignored') return { state: m, effects: NO_EFFECTS, outcome: 'ignored' }
  if (cell === 'invalid_state') return { state: m, effects: NO_EFFECTS, outcome: 'invalid_state' }
  const step = (cell as (m: DialerModel, e: DialerEvent) => Step | null)(m, e)
  if (!step) return { state: m, effects: NO_EFFECTS, outcome: 'ignored' }
  return { state: step.state, effects: step.effects, outcome: 'applied' }
}

