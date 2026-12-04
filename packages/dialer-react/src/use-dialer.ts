// useDialer(): the provider's Dialer and its snapshot, on useSyncExternalStore.

import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { Call, Dialer, DialerSnapshot } from '@ibubbl/dialer'
import { subscribeTo, useProvidedDialer } from './context.js'

/** What `useDialer()` returns: the same object until the Dialer's snapshot changes. */
export type DialerState = {
  /**
   * The Dialer: call `start()`, `call()`, `enableAudio()` on it. Null on the
   * first render and on the server (the provider creates it in an effect).
   */
  readonly dialer: Dialer | null
  /** Its snapshot (status, isReady, lines, allowance, audioPlayable, warnings…); null while `dialer` is null. */
  readonly snapshot: DialerSnapshot | null
  /** The active call (placed, or answered here), to hang up or mute; pass it to `useCall()`. */
  readonly activeCall: Call | null
  /** The inbound calls ringing here, to accept or ignore. */
  readonly incomingCalls: readonly Call[]
}

const NO_CALLS: readonly Call[] = Object.freeze([])

/**
 * The provider's Dialer and its current snapshot. The component re-renders
 * when the snapshot changes, and only then. Use it inside `<DialerProvider>`.
 *
 * @example
 * function DialerBar() {
 *   const { dialer, snapshot, activeCall, incomingCalls } = useDialer()
 *   if (!dialer || !snapshot) return null
 *   if (!snapshot.isReady) return <button onClick={() => dialer.start()}>Go online</button>
 *   return (
 *     <>
 *       {incomingCalls.map((c) => <button key={c.getSnapshot().ref} onClick={() => c.accept()}>Answer {c.remoteNumber}</button>)}
 *       {activeCall && <button onClick={() => activeCall.hangup()}>Hang up</button>}
 *     </>
 *   )
 * }
 */
export function useDialer(): DialerState {
  const dialer = useProvidedDialer('useDialer()')
  const subscribe = useMemo(() => subscribeTo(dialer), [dialer])
  const getSnapshot = useCallback((): DialerSnapshot | null => (dialer ? dialer.getSnapshot() : null), [dialer])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo<DialerState>(() => ({
    dialer,
    snapshot,
    activeCall: dialer && snapshot?.activeCall ? dialer.activeCall : null,
    incomingCalls: dialer && snapshot && snapshot.incomingCalls.length > 0 ? dialer.incomingCalls : NO_CALLS,
  }), [dialer, snapshot])
}
