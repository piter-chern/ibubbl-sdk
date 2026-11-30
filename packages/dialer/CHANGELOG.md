# @ibubbl/dialer

## 0.2.0

### Minor Changes

- A 404 from iBubbl about one call (looking a call up, its answer, its outcome, ending it) is now `call_not_found`. It used to read as `dialer_not_enabled`, which made a working dialer look switched off. A 404 on the session-wide routes (token, starting a call, line lookup, live calls), or one without iBubbl's error code, is still `dialer_not_enabled`.
- `dialer.endLiveCall(id)` for a call that is already over now rejects with `call_not_found`.
- Quieter logs for routine 404s: reporting the outcome of, or ending, a call that's already gone logs at info instead of warn. A 404 when looking up a call or its answer still warns, now as `call_not_found`. `conversationLineFor()` on a half-typed number logs at debug instead of warn, and still rejects with `invalid_number`.
- `AllowanceLine.line_id` (from `@ibubbl/dialer-protocol` 0.2.0): each line in the calling limits now carries its line ID, so you can match it to `dialer.lines[].id`.

## 0.1.0

### Minor Changes

- Initial release. Make and take calls on your iBubbl lines from your own UI, in the browser. `Dialer` and `Call` cover outbound and inbound calls, token renewal through your `tokenProvider`, audio unlock, microphone and speaker selection, typed warnings with suggested UI, and structured, redacted logging.
