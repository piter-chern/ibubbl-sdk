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
    return res.json()
  },
})

button.onclick = async () => {
  await dialer.start() // from a click: microphone permission + audio unlock
  const call = await dialer.call('+13475550100')
  call.on('closed', ({ reason }) => console.log('call ended:', reason))
}
```

Status: pre-release (0.x). Not published yet. The guide lives at docs.ibubbl.com.
