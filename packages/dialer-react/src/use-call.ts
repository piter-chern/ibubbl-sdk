// useCall(call): one call's snapshot, on useSyncExternalStore.

import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { Call, CallSnapshot } from '@ibubbl/dialer'
import { subscribeTo, useProvidedDialer } from './context.js'

/**
 * One call's current snapshot (state, muted, contactName, closeReason,
 * warnings…), or null for no call. The component re-renders when that call
 * changes, and only then. Pass a call from this provider's Dialer
 * (`useDialer().activeCall`, `incomingCalls`, the `incoming` event or
 * `dialer.call()`); use the Call itself for commands (`accept()`, `hangup()`,
 * `mute()`).
 *
 * Passing another call switches at once: the very render that receives the
 * new call shows its snapshot, and the old call's later changes no longer
 * reach this component. A closed call keeps its last snapshot.
 *
 * @example
 * function CallPanel({ call }: { call: Call | null }) {
 *   const snap = useCall(call)
 *   if (!call || !snap) return null
 *   return (
 *     <div>
 *       {snap.contactName ?? snap.remoteNumber}: {snap.state}
 *       <button onClick={() => call.mute(!snap.muted)}>{snap.muted ? 'Unmute' : 'Mute'}</button>
 *       <button onClick={() => call.hangup()}>Hang up</button>
 *     </div>
 *   )
 * }
 */
export function useCall(call: Call | null | undefined): CallSnapshot | null {
  const dialer = useProvidedDialer('useCall()')
  const subscribe = useMemo(() => subscribeTo(dialer), [dialer])
  const getSnapshot = useCallback((): CallSnapshot | null => (call ? call.getSnapshot() : null), [call])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
