---
'@ibubbl/dialer-protocol': minor
'@ibubbl/dialer': minor
---

New error code `call_not_found` (not retryable): this dialer session can't see that call (unknown, another session's, too old, or already over).

On the routes that name one call (`GET /calls/{id}`, `/calls/{id}/answered`, `/calls/{id}/outcome`, `/calls/by-attempt/{id}`, `/calls/end`), iBubbl's 404 `not_found` is now `call_not_found` instead of `dialer_not_enabled`. `dialer.endLiveCall(id)` for a call that is already over now rejects with `call_not_found`. A 404 on `/token`, `/calls/prepare`, `/lines/for` or `/calls/live`, and a bare 404 without iBubbl's code on any route, are still `dialer_not_enabled`.

Log levels: a call-route 404 on `/calls/{id}` and `/answered` still warns (as `call_not_found`); on `/outcome` and `/calls/end` it is logged at info; by-attempt's not-yet 404 stays at debug. `/lines/for` refusing a half-typed number (`invalid_number`) is logged at debug instead of warn; `conversationLineFor()` still rejects with `invalid_number`.
