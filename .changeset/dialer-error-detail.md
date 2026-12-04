---
"@ibubbl/dialer": patch
---

When iBubbl refuses a token request, the dialer's `tokenRefreshFailed` and `error` events now carry its message, `status`, `requestId` and `detail`, the same as a `dialer.call()` rejection. They used to carry only `code` and `retryable`. The `microphone_unavailable` `error` event has the same message as the `start()` rejection. Errors with no backend answer (e.g. `connection_failed`) still carry the code alone.
