# @ibubbl/dialer

Make and take calls on your iBubbl lines from your own UI, in the browser.

```ts
import { Dialer } from '@ibubbl/dialer'

const dialer = new Dialer({
  // Your server mints the token with your API key (see @ibubbl/dialer-server).
  tokenProvider: async ({ sessionId, reason }) => {
    const res = await fetch('/my-server/ibubbl-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, reason }),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      // Your server answers errors as { error: { code, message } } (see @ibubbl/dialer-server).
      // Keeping iBubbl's code tells the SDK whether to retry (rate_limited) or stop (dialer_not_enabled).
      throw Object.assign(new Error(body?.error?.message ?? `Token server: ${res.status}`), { code: body?.error?.code })
    }
    return body
  },
})

button.onclick = async () => {
  await dialer.start() // from a click: microphone permission + audio unlock
  const call = await dialer.call('+13475550100')
  call.on('closed', ({ reason }) => console.log('call ended:', reason))
}
```

Good to know:

- **Safari pauses background tabs.** A dialer tab that Safari has put in the background doesn't ring
  until it's brought forward. When it wakes after its calling credentials expired, the dialer warns
  `registration_lost`, goes `degraded`, registers again by itself and clears the warning. Keep the
  dialer's tab visible in Safari if reps must not miss calls.
- **`busy`** means the call was refused with a busy signal: the callee was busy, or the call was
  refused as busy before it rang (for example by a concurrent-call cap). The SDK can't tell these
  apart; iBubbl's call record may then say `failed`.

Status: pre-release (0.x), on npm. Read the guide: [Build your own dialer](https://docs.ibubbl.com/guides/build-your-own-dialer).
