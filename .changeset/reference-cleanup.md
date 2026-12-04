---
"@ibubbl/dialer-protocol": patch
"@ibubbl/dialer": patch
"@ibubbl/dialer-react": patch
"@ibubbl/dialer-server": patch
---

Clearer type docs and READMEs. `CloseReason`, `CallState` and `CallAllowance` say plainly what each value means. The `MintTokenRequest` docs give the exact `session_id` reuse rule and the `external_user_id` rules, and say that `@ibubbl/dialer` ignores `play_incoming_ringtone` and `debug_log`. `mintToken()` lists every error code. `CallSnapshot.ref` is documented as a stable local key, for React keys. The README samples type-check under `strict`.

`@ibubbl/dialer` now also exports `DIALER_ERRORS` (every error code with its `retryable`) and the types `DialerErrorInfo`, `TokenRequestReason`, `AllowanceCounter`, `AllowanceLine` and `AllowanceLineState`, so you no longer need `@ibubbl/dialer-protocol` for them.
