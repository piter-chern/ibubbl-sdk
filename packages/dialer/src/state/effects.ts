// Effects: what a transition asks the engine to do, as plain data. The
// engine's executor handles every kind (the effect-coverage test proves each
// kind is produced by some transition and handled by the executor).

import type { CloseReason, DialerErrorInfo, CallState, TokenRequestReason } from '@ibubbl/dialer-protocol'

/** Timers the state machines start (the engine owns the clock). */
export type TimerName = 'outcomeDeadline' | 'audioDeadline' | 'holdDeadline' | 'closeDeadline' | 'acceptDeadline' | 'reconnectGrace' | 'reregister' | 'registrationStable'

/** What a /calls/end targets. */
export type EndTargetRef = { readonly callId: string } | { readonly attemptId: string }

/** A public call event (the API emits it on the Call). */
export type CallPublicEvent =
  | { readonly name: 'state'; readonly state: CallState; readonly previous: CallState | null }
  | { readonly name: 'accepted' }
  | { readonly name: 'reconnecting' }
  | { readonly name: 'reconnected' }
  | { readonly name: 'closed'; readonly reason: CloseReason; readonly error: DialerErrorInfo | null }
  | { readonly name: 'mute'; readonly muted: boolean }
  | { readonly name: 'warning'; readonly warning: string }
  | { readonly name: 'warningCleared'; readonly warning: string }
  | { readonly name: 'error'; readonly error: DialerErrorInfo }

/** A public dialer event the state machine decides (the engine adds the others). */
export type DialerPublicEvent =
  | { readonly name: 'ready' }
  | { readonly name: 'warning'; readonly warning: string }
  | { readonly name: 'warningCleared'; readonly warning: string }
  | { readonly name: 'tokenRefreshFailed'; readonly error: DialerErrorInfo; readonly retryInMs: number | null }
  | { readonly name: 'error'; readonly error: DialerErrorInfo }
  | { readonly name: 'destroyed' }

/** Why the dialer asks for a token. */
export type TokenRefreshReason = TokenRequestReason | 'rejected' | 'expiring' | 'online' | 'wall_clock' | 'lapsed'

/** Every effect. */
export type Effect =
  | { readonly kind: 'backend.prepare'; readonly callRef: string; readonly to: string; readonly lineId: string | null; readonly idempotencyKey: string }
  | { readonly kind: 'backend.callDetails'; readonly callRef: string; readonly target: EndTargetRef }
  | { readonly kind: 'backend.answered'; readonly callRef: string; readonly callId: string }
  | { readonly kind: 'backend.outcome'; readonly callRef: string; readonly callId: string }
  | { readonly kind: 'backend.end'; readonly callRef: string; readonly target: EndTargetRef }
  | { readonly kind: 'token.refresh'; readonly reason: TokenRefreshReason }
  | { readonly kind: 'transport.register' }
  /** Leave the shared ring (Device.unregister) while keeping the device and its live call. */
  | { readonly kind: 'transport.unregister' }
  | { readonly kind: 'transport.updateToken' }
  | { readonly kind: 'transport.destroy' }
  | { readonly kind: 'transport.connect'; readonly callRef: string; readonly attemptId: string; readonly to: string }
  | { readonly kind: 'transport.accept'; readonly callRef: string }
  | { readonly kind: 'transport.ignore'; readonly callRef: string }
  | { readonly kind: 'transport.disconnect'; readonly callRef: string }
  | { readonly kind: 'transport.mute'; readonly callRef: string; readonly muted: boolean }
  | { readonly kind: 'transport.digits'; readonly callRef: string; readonly digits: string }
  | { readonly kind: 'media.release'; readonly callRef: string | null }
  | { readonly kind: 'timer.start'; readonly scope: string; readonly name: TimerName; readonly ms: number; readonly jitter: boolean }
  | { readonly kind: 'timer.cancel'; readonly scope: string; readonly name: TimerName }
  | { readonly kind: 'emit'; readonly target: 'call'; readonly callRef: string; readonly event: CallPublicEvent }
  | { readonly kind: 'emit'; readonly target: 'dialer'; readonly event: DialerPublicEvent }
  | { readonly kind: 'beacon.end'; readonly callRef: string; readonly target: EndTargetRef }
  | { readonly kind: 'beacon.releaseToken' }

/** An effect's kind. */
export type EffectKind = Effect['kind']

/** Every effect kind (the coverage test checks this list against both tables and the executor). */
export const EFFECT_KINDS: readonly EffectKind[] = [
  'backend.prepare', 'backend.callDetails', 'backend.answered', 'backend.outcome', 'backend.end',
  'token.refresh',
  'transport.register', 'transport.unregister', 'transport.updateToken', 'transport.destroy', 'transport.connect', 'transport.accept',
  'transport.ignore', 'transport.disconnect', 'transport.mute', 'transport.digits',
  'media.release', 'timer.start', 'timer.cancel', 'emit', 'beacon.end', 'beacon.releaseToken',
]

/** The page-close order (plan §6A): transport effects first, beacons last. */
export function pageCloseOrder(effect: Effect): number {
  if (effect.kind.startsWith('transport.')) return 0
  if (effect.kind.startsWith('beacon.')) return 2
  return 1
}
