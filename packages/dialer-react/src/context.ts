// The provider's context: the Dialer it created, or null until its first
// effect ran (and always on the server). Internal: apps use the hooks.

import { createContext, useContext } from 'react'
import type { Dialer } from '@ibubbl/dialer'

/**
 * What `<DialerProvider>` shares with its hooks.
 *
 * @internal
 */
export type DialerContextValue = {
  /** The provider's Dialer; null until it is created. */
  readonly dialer: Dialer | null
}

/**
 * The provider's context (null outside a provider).
 *
 * @internal
 */
export const DialerContext = createContext<DialerContextValue | null>(null)

/**
 * The provider's Dialer (null until created); throws outside `<DialerProvider>`.
 *
 * @internal
 */
export function useProvidedDialer(hook: string): Dialer | null {
  const value = useContext(DialerContext)
  if (!value) throw new Error(`${hook} must be used inside <DialerProvider>. Mount <DialerProvider> once, at your app's root.`)
  return value.dialer
}

const noop = (): void => {}

/**
 * `subscribe` for useSyncExternalStore: the Dialer's snapshot changes (a
 * call's changes included), or nothing while there is no Dialer.
 *
 * @internal
 */
export function subscribeTo(dialer: Dialer | null): (listener: () => void) => () => void {
  return dialer ? (listener) => dialer.subscribe(listener) : () => noop
}
