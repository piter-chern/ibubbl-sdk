---
'@ibubbl/dialer': patch
---

A normal outbound call no longer logs `backend.failure … code: "dialer_not_enabled"` at warn. While an outbound call's id isn't recorded yet, iBubbl answers the SDK's lookup with 404 `not_found`; the SDK retries it and now logs each of those at debug (`not_yet: true`). If the id never arrives, it logs one warn, `backend.failure { call: "callByAttempt", gave_up: true, attempts }`. Any other refusal on that lookup is still logged at warn.
