---
'@ibubbl/dialer-protocol': patch
'@ibubbl/dialer': patch
'@ibubbl/dialer-react': patch
'@ibubbl/dialer-server': patch
---

What happens to a ringing call when a tab goes away, said correctly, and one registration fix.

- Fix: after a network drop during a call, a tab could stay `degraded` with `registration_lost`, unable to ring, for up to 30 seconds after it came back online, even once the call had ended (or until the app called `reconnect()`). When the last call ends and the dialer is online but still not registered, it now registers again at once. If a registration it already sent is still unanswered, it sends it again then instead of waiting 30 seconds. Once registered, it clears the warning and returns to `ready`.
- Reloading, closing or `destroy()`ing a tab while a call rings drops that call from this tab only. Every other tab, embedded dialer and dashboard tab keeps ringing and can still answer. If nothing else is ringing, the caller hears ringing until the ring times out (about 30 seconds), as if nobody had answered; they are not sent to voicemail early. The `destroy_while_ringing` warning text, its one-time `console.warn`, the ringing "leave page?" text and the `destroy()` and `protectRinging` docs used to say the ring ended for everyone and sent the caller to voicemail; they now say this. `protectRinging` stays on by default: it keeps this tab able to answer.
- `@ibubbl/dialer-react`: the `<DialerProvider>` docs say the same.
- The package READMEs now say the packages are on npm and link to the guide.
- `@ibubbl/dialer-protocol`, `@ibubbl/dialer-server`: released with `@ibubbl/dialer` 0.2.2, with no changes of their own besides the README.
