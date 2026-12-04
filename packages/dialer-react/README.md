# @ibubbl/dialer-react

React bindings for [`@ibubbl/dialer`](../dialer): `<DialerProvider>`, `useDialer()` and `useCall()`.
React 18 or 19.

## Mount the provider once, at your app's root

```tsx
// main.tsx
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import type { TokenRequest, TokenResponse } from '@ibubbl/dialer'
import { DialerProvider } from '@ibubbl/dialer-react'
import { router } from './router'

const tokenProvider = async ({ sessionId, reason }: TokenRequest): Promise<TokenResponse> => {
  // Your server mints the token with your API key (see @ibubbl/dialer-server).
  const res = await fetch('/my-server/ibubbl-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, reason }),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    // Keep your server's { error: { code } }: it tells the SDK whether to retry.
    throw Object.assign(new Error(body?.error?.message ?? `Token server: ${res.status}`), { code: body?.error?.code })
  }
  return body
}

createRoot(document.getElementById('root')!).render(
  // Above the router: a route change must never unmount it.
  <DialerProvider options={{ tokenProvider }}>
    <RouterProvider router={router} />
  </DialerProvider>,
)
```

**Why the root:** the provider destroys its Dialer when it unmounts, and destroying a
Dialer while a call rings drops that call from this page: other tabs and the iBubbl dashboard
keep ringing, but this page can no longer answer it, and a rep with no other tab open misses the
call. The Dialer warns `destroy_while_ringing` (and writes one `console.warn`), but by then
this page has lost the call. A route change in a single-page app never
fires the browser's "leave page?" prompt, so mounting the provider inside a page or a
route is the one way to cause this. Put it above the router.

## Use it

```tsx
import { useCall, useDialer } from '@ibubbl/dialer-react'
import type { Call } from '@ibubbl/dialer'

function Phone() {
  const { dialer, snapshot, activeCall, incomingCalls } = useDialer()
  if (!dialer || !snapshot) return null // the first render (and the server)

  if (!snapshot.isReady) {
    // start() from a click: microphone permission + audio unlock.
    return <button onClick={() => dialer.start()}>Go online</button>
  }
  return (
    <>
      {incomingCalls.map((call) => (
        <div key={call.getSnapshot().ref}>
          {call.remoteNumber} <button onClick={() => call.accept()}>Answer</button>
          <button onClick={() => call.ignore()}>Ignore</button>
        </div>
      ))}
      <CallPanel call={activeCall} />
      <button disabled={!!activeCall} onClick={() => dialer.call('+13475550100')}>Call</button>
    </>
  )
}

function CallPanel({ call }: { call: Call | null }) {
  const snap = useCall(call) // re-renders when this call changes
  if (!call || !snap) return null
  return (
    <div>
      {snap.contactName ?? snap.remoteNumber}: {snap.state}
      <button onClick={() => call.mute(!snap.muted)}>{snap.muted ? 'Unmute' : 'Mute'}</button>
      <button onClick={() => call.hangup()}>Hang up</button>
    </div>
  )
}
```

- `useDialer()` returns `{ dialer, snapshot, activeCall, incomingCalls }`, the same object
  until the Dialer's snapshot changes. Both hooks use `useSyncExternalStore`, so a
  component re-renders only on a real change.
- `useCall(call)` returns that call's snapshot (or null). Passing another call switches at
  once; a closed call keeps its last snapshot.
- `dialer` is **null on the first render and on the server**: the provider creates the
  Dialer in an effect, never during render (a render can run twice or be thrown away).
  It is safe in server-rendered apps; the bundle is marked `'use client'`.
- **Strict Mode** is fine: its extra mount → unmount creates and destroys one Dialer
  before anything can start it, so there is only ever one voice connection.
- `options` are read once, at mount. `tokenProvider` is the exception: the Dialer always
  calls the latest one you passed, so an inline function is fine.
- Commands (`start()`, `call()`, `accept()`, `hangup()`, `mute()`, `enableAudio()`) are on
  the `Dialer` and `Call` objects; see `@ibubbl/dialer`.

Status: pre-release (0.x), on npm. Read the guide: [Build your own dialer](https://docs.ibubbl.com/guides/build-your-own-dialer).
