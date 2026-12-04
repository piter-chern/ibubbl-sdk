// <DialerProvider>: creates one Dialer for the app and destroys it on
// unmount.
//
// The Dialer is created in an effect, never during render: `new Dialer()`
// opens a tab channel and page listeners, and a render can run twice (Strict
// Mode) or be thrown away (Suspense, concurrent rendering) with no cleanup.
// So the hooks see `dialer: null` on the first render and on the server.
// Under Strict Mode's mount → unmount → mount, the first Dialer is destroyed
// before anything could start it (start() needs a click), so there is only
// ever one voice device and nothing is left listening.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Dialer } from '@ibubbl/dialer'
import type { DialerOptions, TokenRequest, TokenResponse } from '@ibubbl/dialer'
import { DialerContext } from './context.js'
import type { DialerContextValue } from './context.js'

/** Props of `<DialerProvider>`. */
export type DialerProviderProps = {
  /**
   * Options for the Dialer the provider creates. They are read once, when the
   * provider mounts; changing them later does not create a new Dialer. The one
   * exception is `tokenProvider`: the Dialer always calls the latest one you
   * passed, so an inline function is fine.
   */
  readonly options: DialerOptions
  /** Your app. */
  readonly children?: ReactNode
}

/**
 * Creates one Dialer for your app, shares it with `useDialer()` and
 * `useCall()`, and destroys it when the provider unmounts.
 *
 * Mount it **once, at your app's root, above the router**. Unmounting it
 * destroys the Dialer, and destroying a Dialer while a call rings drops that
 * call from this page: other tabs and the iBubbl dashboard keep ringing, but this
 * page can no longer answer it (the Dialer warns `destroy_while_ringing`).
 * A route change never fires the browser's "leave page?" prompt, so only
 * mounting at the root prevents this.
 *
 * The Dialer is created after the first render (in an effect), so
 * `useDialer().dialer` is null on that render and on the server.
 *
 * @example
 * // main.tsx — the provider wraps the router, not a page.
 * createRoot(document.getElementById('root')!).render(
 *   <DialerProvider options={{ tokenProvider: (req) => fetchDialerToken(req) }}>
 *     <RouterProvider router={router} />
 *   </DialerProvider>,
 * )
 */
export function DialerProvider({ options, children }: DialerProviderProps): ReactNode {
  const latest = useRef(options)
  const [dialer, setDialer] = useState<Dialer | null>(null)

  // Declared first, so the creating effect below already sees these options.
  useEffect(() => {
    latest.current = options
  })

  useEffect(() => {
    const initial = latest.current
    const tokenProvider = (request: TokenRequest): Promise<TokenResponse> => latest.current.tokenProvider(request)
    // A missing or wrong tokenProvider goes through unchanged, so new Dialer() reports it.
    const created = new Dialer(typeof initial.tokenProvider === 'function' ? { ...initial, tokenProvider } : initial)
    setDialer(created)
    return () => {
      setDialer(null)
      // Teardown is synchronous inside destroy(); the promise only reports completion.
      void created.destroy()
    }
  }, [])

  const value = useMemo<DialerContextValue>(() => ({ dialer }), [dialer])
  return <DialerContext.Provider value={value}>{children}</DialerContext.Provider>
}
