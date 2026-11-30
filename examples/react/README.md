# react example

A React dialer on `@ibubbl/dialer-react`, served by Vite on http://localhost:5174.
[`src/main.tsx`](src/main.tsx) mounts the provider; [`src/App.tsx`](src/App.tsx) is the UI.

## The provider goes at the root

`<DialerProvider>` is mounted **once, at the app root, above the router**:

```tsx
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DialerProvider options={{ tokenProvider }}>
      <App />   {/* your router goes here */}
    </DialerProvider>
  </StrictMode>,
)
```

Unmounting the provider destroys the Dialer, and destroying a Dialer while a call rings drops
that call from this page: other tabs and the dashboard keep ringing, but this page can no
longer answer it (the Dialer warns `destroy_while_ringing`). A route change never shows the
browser's "leave page?" prompt, so only a root mount prevents it. Strict Mode is fine: the
provider creates the Dialer in an effect, so `useDialer().dialer` is `null` on the first render.

## Run it

```bash
# repo root, once
npm ci && npm run build
# terminal 1: the token server (see its README for .env)
cd examples/node-token-server && npm run build && npm start
# terminal 2
cd examples/react && npm run dev
```

Open http://localhost:5174 in Chrome or Safari (desktop).

## What to try

1. **Go online:** `dialer.start()` from the click (microphone prompt, audio unlocked in the
   click). **Enable sound** appears while `snapshot.audioPlayable` is false; its click calls
   `dialer.enableAudio()`.
2. **Call:** the **Calling from** picker is preselected by `dialer.conversationLineFor(number)`;
   a stale answer (the number changed meanwhile) is dropped.
3. **On the call** (`useCall(activeCall)`): Mute / Unmute, microphone and speaker switching,
   **Hang up**.
4. **Inbound:** a ringing call shows **Answer** / **Ignore** (`incomingCalls` from `useDialer()`).
   It rings on every tab and dashboard of the account at once; the first to answer gets it.

Reloading or closing the tab while a call rings loses that call for this tab only: other tabs
and the dashboard keep ringing, and if nothing else rings the caller hears ringing until the
ring times out (about 30 seconds). The SDK's "leave page?" prompt guards it, but only after the
user has clicked on the page. One live call at a time across the platform during the beta.
