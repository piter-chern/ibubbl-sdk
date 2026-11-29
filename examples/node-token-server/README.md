# node-token-server example

The server behind your page's `tokenProvider`: Express + `@ibubbl/dialer-server`. The
[plain-js](../plain-js) and [react](../react) examples call it through their Vite dev
server (`/api` is proxied here), so the page and this server share one origin.

**The API key stays here.** It is read from the environment, sent only to iBubbl in the
`Authorization` header, and never appears in a response, a header or a log line (the tests
check this).

## Run it

From the repo root, once: `npm ci && npm run build`. Then:

```bash
cd examples/node-token-server
cp .env.example .env      # fill in IBUBBL_API_KEY and IBUBBL_LINE_IDS
npm run build
npm start                 # http://127.0.0.1:8787
```

Your account must have the dialer SDK turned on (iBubbl enables it per account during the beta);
otherwise every mint answers `403 dialer_not_enabled`.

## `POST /api/ibubbl-token`

The page posts `{ "sessionId": "<the Dialer's sessionId>" | null }`. The server:

1. checks the request's `Origin` against `ALLOWED_ORIGINS`;
2. decides who the user is. Here that is the fixed `EXAMPLE_USER_ID`; your server takes it from
   its own login session. Send an **opaque id** (a database id), never an email or a name:
   iBubbl shows it in `/v1/calls`, webhooks and the event feed;
3. mints with `mintToken()`, passing `sessionId` back as `session_id` so the session (and its
   per-session call limits) is reused. If iBubbl answers `409 session_ended` or
   `409 session_mismatch` (the lines, origins or user changed), it mints once more without
   `session_id`;
4. returns iBubbl's answer **unchanged**: that is exactly what the browser's `tokenProvider`
   resolves to.

Errors come back as `{ "error": { "code", "message", "retryable", "retry_after_seconds" } }` with
iBubbl's status (`502 connection_failed` when iBubbl can't be reached) and its `Retry-After`. The
example front-ends throw an `Error` carrying `code`, so the SDK knows whether retrying can help.

Mints are limited to 30 a minute per account. Each open page mints about every 7.5 minutes.

## `npm run feed`: the event feed

```bash
npm run feed
```

Prints the account's call events (`call.completed`, `call.missed`, `call.voicemail`,
`call.voicemail_transcribed`) from `GET /v1/event-feed` with `EventFeedClient`, keeping its
cursor in `.feed-cursor`. Events usually appear within seconds of the call ending and can lag
longer behind a slow write on iBubbl's side; delivery is at least once, so de-duplicate by
`event.id`.
