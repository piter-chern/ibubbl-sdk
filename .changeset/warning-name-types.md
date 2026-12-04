---
"@ibubbl/dialer-protocol": patch
"@ibubbl/dialer": patch
---

`call.warnings`, `CallSnapshot.warnings` and `DialerSnapshot.warnings` are typed with the warning names (`CallWarningName` / `DialerWarningName`), the same as the `warning` events, so editors complete them. They stay open to names a later version adds. `CALL_WARNINGS`, `DIALER_WARNINGS` and their types are still exported by `@ibubbl/dialer`.
