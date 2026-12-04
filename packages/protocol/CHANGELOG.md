# @ibubbl/dialer-protocol

## 0.2.8

### Patch Changes

- Now holds the warning catalog (`CALL_WARNINGS`, `DIALER_WARNINGS`, `WarningInfo`, `CallWarningName`, `DialerWarningName`), so `@ibubbl/dialer`'s snapshot types can name the warnings. `@ibubbl/dialer` re-exports all five unchanged.
- The `invalid_state` description also covers an invalid argument (e.g. `sendDigits('abc')`), which is how `@ibubbl/dialer` uses it.

## 0.2.7

### Patch Changes

- Clearer type docs. `CloseReason`, `CallState` and `CallAllowance` say what each value means. `MintTokenRequest` gives the exact `session_id` reuse rule (`inbound`, and `default_line_id` when sent, must match too) and the `external_user_id` length and character rules, and says that `@ibubbl/dialer` ignores `play_incoming_ringtone` and `debug_log`. The `link_*` error codes are marked as embedded-dialer only. No code changes.

## 0.2.6

### Patch Changes

- Source maps no longer embed the original source (`sourcesContent`), like `@ibubbl/dialer`'s. They still map stack traces to file and line.

## 0.2.5

### Patch Changes

- The README says the package is on npm. No code changes.

## 0.2.4

### Patch Changes

- `installLoglevelForwarding` and `LoglevelLike` are now internal. They were only ever used by `@ibubbl/dialer` itself, so they are no longer in the public types or the SDK reference. The runtime export stays for `@ibubbl/dialer`.

## 0.2.3

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.3. No changes of its own.

## 0.2.2

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.2. No changes of its own.

## 0.2.1

### Patch Changes

- Docs only: `call_owned_elsewhere` is for another tab or app of the same user (`external_user_id`); the `at_once` counters count answered incoming calls as well as outbound calls; the `busy` close reason can also mean the call was refused as busy before it rang. Released with `@ibubbl/dialer` 0.2.1.

## 0.2.0

### Minor Changes

- New error code `call_not_found` (not retryable): this dialer session can't see that call. It is unknown, belongs to another session, is too old, or is already over.
- `AllowanceLine` has a new field, `line_id: string | null`: the line's ID (the oldest of your lines with this number if several share it), to match against `dialer.lines[].id`. A backend that doesn't send it gives null or leaves it out; treat absent as null. `readAllowance()` accepts both.

## 0.1.0

### Minor Changes

- Initial release. The shared vocabulary of the iBubbl dialer: call states, close reasons, the stable error codes, the calling-limits shape and a few pure helpers (including log scrubbing). Zero runtime dependencies. Used by `@ibubbl/dialer` and `@ibubbl/dialer-server`; you rarely need it directly.
