# @ibubbl/dialer-server

**Server only.** Token minting and the ordered call event feed for the iBubbl dialer.
Both use your iBubbl API key, so this package must never run in a browser: a browser
bundle that picks it up gets a stub that throws
`@ibubbl/dialer-server is server-only: it uses your API key`. Node ≥ 22.14.

## `mintToken()`: the endpoint behind your page's `tokenProvider`

```ts
import express from 'express'
import { IbubblApiError, mintToken } from '@ibubbl/dialer-server'

const app = express()
app.use(express.json())

// Your own auth decides who the user is; the API key stays on the server.
app.post('/my-server/ibubbl-token', async (req, res) => {
  try {
    const token = await mintToken({
      line_ids: [process.env.IBUBBL_LINE_ID!],
      external_user_id: currentUserId(req), // your own auth: an opaque id, never an email
      allowed_origins: ['https://app.example.com'],
      // The page passes its sessionId back on every refresh: the session is reused.
      ...(req.body.sessionId ? { session_id: req.body.sessionId } : {}),
    }, { apiKey: process.env.IBUBBL_API_KEY! })
    res.json(token) // hand it to the page's tokenProvider unchanged
  } catch (err) {
    const status = err instanceof IbubblApiError && err.status ? err.status : 502
    // One error shape for your page's tokenProvider: { error: { code, message } }.
    // Keep iBubbl's code: it tells the SDK whether retrying can help.
    res.status(status).json({
      error: err instanceof IbubblApiError
        ? { code: err.code, message: err.message }
        : { code: 'unknown_error', message: 'The token server failed.' },
    })
  }
})
```

`mintToken()` never retries by itself (the browser SDK retries its `tokenProvider` with
backoff). It rejects with an `IbubblApiError` carrying the backend's code:

- 401 `unauthorized`;
- 403 `dialer_not_enabled` or `forbidden`;
- 404 `line_not_found`;
- 409 `session_mismatch` or `session_ended`: mint again without `session_id`;
- 422 `invalid_line_ids`, `invalid_default_line_id`, `line_unavailable`,
  `invalid_allowed_origins`, `invalid_external_user_id`, `invalid_ttl` or `validation_error`;
- 429 `rate_limited` (30 a minute per account; `retryAfterSeconds`);
- 503 `call_limits_unavailable` (retryable);
- `connection_failed` (status 0: no answer).

## `EventFeedClient`: call events without webhooks

```ts
import { EventFeedClient } from '@ibubbl/dialer-server'

const feed = new EventFeedClient({
  apiKey: process.env.IBUBBL_API_KEY!,
  loadCursor: () => db.get('ibubbl_feed_cursor'),
  saveCursor: (cursor) => db.set('ibubbl_feed_cursor', cursor),
})
process.on('SIGTERM', () => feed.stop())

await feed.run(async (event) => {
  // call.completed | call.missed | call.voicemail | call.voicemail_transcribed
  await upsertCall(event.id, event.type, event.data) // idempotent by event.id
})
```

- **Long poll:** each request waits up to `wait` seconds (default 25) for something new.
- **Cursor:** saved after your handler finished each page, so a crash re-delivers that page,
  never skips it. A cursor unused for 7 days expires (410 `cursor_expired`): the client
  restarts from the oldest event kept and calls `onCursorExpired`.
- **De-duplication is by `id`** (the same `evt_…` id as the webhook). Delivery is at least
  once across restarts, so make your handler idempotent by `event.id`.
- **Backoff:** network errors, 429 (60 requests a minute per key; 2 long polls at once per
  account) and 5xx are retried with jittered backoff, never sooner than `Retry-After`
  (`onRetry` tells you). `unauthorized`, `event_feed_not_enabled` and `invalid_cursor`
  stop `run()` with that error, as does an error your handler throws.
- `nextPage()` makes one request and returns `{ events, cursor, hasMore }` without saving
  anything, for a cron job or your own loop.

Status: pre-release (0.x), on npm. Read the guide: [Build your own dialer](https://docs.ibubbl.com/guides/build-your-own-dialer).
