---
'@ibubbl/dialer-server': minor
---

First pre-release of `@ibubbl/dialer-server` (Node only, uses your API key): `mintToken()` for POST /v1/dialer/tokens, and `EventFeedClient` for GET /v1/event-feed (long poll, cursor load/save hooks, restart on an expired cursor, de-duplication by event id, jittered backoff honouring Retry-After). `IbubblApiError` carries the backend's error codes. A browser bundle gets a stub that throws.
