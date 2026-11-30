# plain-js example

A whole dialer page on `@ibubbl/dialer` in plain JavaScript (type-checked through JSDoc),
served by Vite on http://localhost:5173. All of it is in [`src/main.js`](src/main.js).

## Run it

```bash
# repo root, once
npm ci && npm run build
# terminal 1: the token server (see its README for .env)
cd examples/node-token-server && npm run build && npm start
# terminal 2
cd examples/plain-js && npm run dev
```

Open http://localhost:5173 in Chrome or Safari (desktop).

## What to try

1. **Go online.** `dialer.start()` runs from this click: the browser asks for the microphone, and
   audio is unlocked inside the click. If the browser still blocks sound, the `audio_blocked`
   warning shows an **Enable sound** button, whose click calls `dialer.enableAudio()`.
2. **Call.** Type a number: after a short pause the page asks `dialer.conversationLineFor(number)`
   and preselects **Calling from** (the line the contact's conversation is on, so the thread stays
   on one number). You can still pick another line; the call uses the line shown.
3. **On the call:** Mute / Unmute, switch the microphone or speaker (some browsers can't pick a
   speaker; the list is then disabled), **Hang up**. The log shows exactly one `closed` with its
   reason.
4. **Inbound.** Call one of the session's lines from a phone: it rings here (and on every other
   tab and dashboard of the account: the first to answer gets it). **Answer** or **Ignore**
   (Ignore stops the ring on this tab only).

## Things the example does on purpose

- **One `Dialer`, created when the page loads.** Destroying a Dialer while a call rings drops
  that call from this page: other tabs and the dashboard keep ringing, but this page can no
  longer answer it. So does reloading or closing the tab while it rings; the SDK asks "leave
  page?" then, but browsers only show that prompt after the user has clicked on the page
  (`start()` from a click gives one).
- **The API key never reaches this page.** The `tokenProvider` asks the token server, which
  mints. CI fails if the built bundle contains server-only code.
- **One live call at a time** across the whole platform during the beta: a second call is
  refused until the first ends.
