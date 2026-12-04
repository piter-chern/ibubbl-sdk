// The snapshot: one immutable object describing the dialer and its calls.
// getSnapshot() returns the SAME object (Object.is) until something really
// changed, so React's useSyncExternalStore never loops. Call snapshots are
// cached per call model object for the same reason.

import type { CallAllowance, CallDirection, CallState, CallWarningName, CloseReason, DialerErrorInfo, DialerLine, DialerWarningName } from '@ibubbl/dialer-protocol'
import type { CallModel } from '../state/call-machine.js'
import type { DialerStatus } from '../state/dialer-machine.js'

/** One call, as the app sees it. */
export type CallSnapshot = {
  /** The backend's calls.id (/v1/calls, call.* webhooks, the event feed); null until known. */
  readonly id: string | null
  /** A stable local key for this call while the page lives (use it as a React key: `call.getSnapshot().ref`). Not an iBubbl id: see `id`. */
  readonly ref: string
  readonly direction: CallDirection
  /** The other party's number (E.164). */
  readonly remoteNumber: string
  /** The contact's name, when the backend knows it (inbound: a moment after `incoming`). */
  readonly contactName: string | null
  readonly lineId: string | null
  readonly lineNumber: string | null
  readonly state: CallState
  readonly closeReason: CloseReason | null
  readonly closeError: DialerErrorInfo | null
  readonly muted: boolean
  /** Always true for a call in this dialer: it is the owner. */
  readonly ownedHere: boolean
  /** Warnings raised and not yet cleared; every name, its meaning and a suggested UI are in `CALL_WARNINGS`. */
  readonly warnings: readonly (CallWarningName | (string & {}))[]
}

/** A live call of the same user, possibly in another tab. */
export type LiveCall = {
  readonly id: string
  readonly direction: CallDirection
  readonly lineNumber: string | null
  /** False: it is on a call elsewhere; only its owner can end it. */
  readonly ownedHere: boolean
}

/** The dialer, as the app sees it. */
export type DialerSnapshot = {
  readonly status: DialerStatus
  /** Calls can be placed and received. */
  readonly isReady: boolean
  readonly sessionId: string | null
  readonly lines: readonly DialerLine[]
  readonly defaultLineId: string | null
  readonly allowance: CallAllowance | null
  /** The browser lets the SDK play audio (AudioContext 'running'). */
  readonly audioPlayable: boolean
  /** The one active call (placed, or answered here), if any. */
  readonly activeCall: CallSnapshot | null
  /** Inbound calls ringing here. */
  readonly incomingCalls: readonly CallSnapshot[]
  readonly liveCalls: readonly LiveCall[]
  /** Dialer warnings raised and not yet cleared; every name, its meaning and a suggested UI are in `DIALER_WARNINGS`. */
  readonly warnings: readonly (DialerWarningName | (string & {}))[]
  /**
   * Late or duplicate events the SDK ignored (debug counter).
   *
   * @hidden
   */
  readonly ignoredEvents: number
  /** Why the dialer stopped, when it did. */
  readonly error: DialerErrorInfo | null
}

const cache = new WeakMap<CallModel, CallSnapshot>()

/** A call model's snapshot (cached per model object). */
export function callSnapshot(m: CallModel): CallSnapshot {
  const hit = cache.get(m)
  if (hit) return hit
  const snap: CallSnapshot = Object.freeze({
    id: m.callId,
    ref: m.callRef,
    direction: m.direction,
    remoteNumber: m.remoteNumber,
    contactName: m.contactName,
    lineId: m.lineId,
    lineNumber: m.lineNumber,
    state: m.lastPublic,
    closeReason: m.closeReason,
    closeError: m.closeError,
    muted: m.muted,
    ownedHere: true,
    warnings: m.warnings,
  })
  cache.set(m, snap)
  return snap
}

const sameList = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((x, i) => Object.is(x, b[i]))

/** Holds the current snapshot; replaces it only on a real change. */
export class SnapshotStore {
  #current: DialerSnapshot
  readonly #listeners = new Set<() => void>()

  constructor(initial: DialerSnapshot) {
    this.#current = Object.freeze(initial)
  }

  get(): DialerSnapshot {
    return this.#current
  }

  /** Publishes `next` if any field differs; tells subscribers. True when it changed. */
  publish(next: DialerSnapshot): boolean {
    const cur = this.#current
    const keys = Object.keys(next) as (keyof DialerSnapshot)[]
    const changed = keys.some((k) => {
      const a = cur[k]
      const b = next[k]
      if (Array.isArray(a) && Array.isArray(b)) return !sameList(a as readonly unknown[], b as readonly unknown[])
      return !Object.is(a, b)
    })
    if (!changed) return false
    this.#current = Object.freeze({ ...next })
    for (const l of [...this.#listeners]) {
      try {
        l()
      } catch {
        // a subscriber that throws must not stop the others
      }
    }
    return true
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  listenerCount(): number {
    return this.#listeners.size
  }
}
