# @ibubbl/dialer

## 0.2.1

### Patch Changes

- `dialer.liveCalls` now lists a call that rang in this tab and was answered somewhere else (another tab, an embedded dialer, the dashboard), with `ownedHere: false`. Before, a tab that rang for a call never showed it as "on a call elsewhere".
- A tab woken after its timers were frozen in the background (Safari) until its voice token expired no longer reports `ready` while unable to ring. When it wakes, it warns `registration_lost`, goes `degraded`, gets a fresh token and registers again by itself, then clears the warning. A tab with a live call only refreshes its token. Safari still doesn't ring a background tab until it's brought forward: keep the dialer's tab visible there.
- Back online after losing its registration, the dialer registers again at once instead of after its retry delay.
- A network blip during a call no longer fires `dialer.on('error')` with `connection_failed`: while a call is answered, or the dialer is already `degraded` or offline, these errors are logged only. The call's own `reconnecting` / `closed` events still say what happened.
- A reconnect shorter than 250 ms no longer fires `reconnecting` and `reconnected`. Longer ones fire both, as before, with `reconnecting` coming 250 ms after the drop.
- When iBubbl refuses a call (`line_not_allowed`, `number_suppressed`, `idempotency_key_used`, `call_limit_reached`, …), the call's `error` event and `closed` error now carry iBubbl's message, class and detail, the same as the rejection of `dialer.call()`. Before, the message was just the code.
- Docs: `CallOwnedElsewhereError` is for another tab or app of the same user (`external_user_id`); another user's call is `call_not_found`. `endLiveCall()` ends this session's own calls in both directions. The `at_once` limits count answered incoming calls as well as outbound calls. The `busy` close reason can also mean the call was refused as busy before it rang (for example by a concurrent-call cap).

## 0.2.0

### Minor Changes

- A 404 from iBubbl about one call (looking a call up, its answer, its outcome, ending it) is now `call_not_found`. It used to read as `dialer_not_enabled`, which made a working dialer look switched off. A 404 on the session-wide routes (token, starting a call, line lookup, live calls), or one without iBubbl's error code, is still `dialer_not_enabled`.
- `dialer.endLiveCall(id)` for a call that is already over now rejects with `call_not_found`.
- Quieter logs for routine 404s: reporting the outcome of, or ending, a call that's already gone logs at info instead of warn. A 404 when looking up a call or its answer still warns, now as `call_not_found`. `conversationLineFor()` on a half-typed number logs at debug instead of warn, and still rejects with `invalid_number`.
- `AllowanceLine.line_id` (from `@ibubbl/dialer-protocol` 0.2.0): each line in the calling limits now carries its line ID, so you can match it to `dialer.lines[].id`.

## 0.1.0

### Minor Changes

- Initial release. Make and take calls on your iBubbl lines from your own UI, in the browser. `Dialer` and `Call` cover outbound and inbound calls, token renewal through your `tokenProvider`, audio unlock, microphone and speaker selection, typed warnings with suggested UI, and structured, redacted logging.
