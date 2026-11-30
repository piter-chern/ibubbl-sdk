---
"@ibubbl/dialer": patch
---

Forwarded debug lines (`debugLog`) and warn-level log entries use the dialer's own wording and error codes. Forwarded lines read `[voice][…]`, the voice service's hosts read `voice-service`, and its error numbers are dropped. A failed registration rejects with `voice registration failed: <code>`.
