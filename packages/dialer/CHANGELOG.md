# @ibubbl/dialer

## 0.2.8

### Patch Changes

- When iBubbl refuses a token request, the dialer's `tokenRefreshFailed` and `error` events now carry its message, `status`, `requestId` and `detail`, the same as a `dialer.call()` rejection. They used to carry only `code` and `retryable`. The `microphone_unavailable` `error` event has the same message as the `start()` rejection. Errors with no backend answer (e.g. `connection_failed`) still carry the code alone.
- `call.sendDigits()` with anything but 1–32 of 0-9 * # w now throws `invalid_state` (nothing is sent), like the SDK's other argument checks. It used to throw `request_refused`, which means iBubbl refused a request. If you catch `request_refused` from `sendDigits()`, catch `invalid_state` instead.
- `call.warnings`, `CallSnapshot.warnings` and `DialerSnapshot.warnings` are typed with the warning names (`CallWarningName` / `DialerWarningName`), the same as the `warning` events, so editors complete them. They stay open to names a later version adds, and still read like a `readonly string[]`. `CALL_WARNINGS`, `DIALER_WARNINGS` and their types are exported as before.

## 0.2.7

### Patch Changes

- Now also exports `DIALER_ERRORS` (every error code with its `retryable`) and the types `DialerErrorInfo`, `TokenRequestReason`, `AllowanceCounter`, `AllowanceLine` and `AllowanceLineState`, so you no longer need `@ibubbl/dialer-protocol` for them.
- `CallSnapshot.ref` is documented: a stable local key for the call while the page lives, for React keys (`call.getSnapshot().ref`). Clearer docs for `CloseReason`, `CallState` and `CallAllowance`. No behaviour changes.

## 0.2.6

### Patch Changes

- Released with `@ibubbl/dialer-protocol` 0.2.6. No changes of its own.

## 0.2.5

### Patch Changes

- Released with `@ibubbl/dialer-protocol` 0.2.5. No changes of its own.

## 0.2.4

### Patch Changes

- Forwarded debug lines (`debugLog`) name the voice service's call identifier in the dialer's own words: `callsid` reads `callid`, `CallSid` reads `CallId`, `call_sid` reads `call_id`. Its value is still redacted.

## 0.2.3

### Patch Changes

- Debug log entries for call and device errors carry the dialer's own error code (`code`, such as `connection_failed`) instead of the voice service's internal number.
- Forwarded debug lines (`debugLog`) and warn-level log entries use the dialer's own wording: lines read `[voice][…]`, the voice service's hosts read `voice-service`, and its error numbers are dropped. A failed registration rejects with `voice registration failed: <code>`.
- The published sourcemaps keep their mappings but no longer embed the source text.
- Internal: the voice engine adapter has neutral module and symbol names. No API change.

## 0.2.2

### Patch Changes

- After a network drop during a call, a tab could stay `degraded` with `registration_lost`, unable to ring, for up to 30 seconds after it came back online, even once the call had ended (or until the app called `reconnect()`). When the last call ends and the dialer is online but still not registered, it now registers again at once. If a registration it already sent is still unanswered, it sends it again then instead of waiting 30 seconds. Once registered, it clears the warning and returns to `ready`.
- Docs and warning text: reloading, closing or `destroy()`ing a tab while a call rings drops that call from this tab only. Every other tab, embedded dialer and dashboard tab keeps ringing and can still answer. If nothing else is ringing, the caller hears ringing until the ring times out (about 30 seconds), as if nobody had answered; they are not sent to voicemail early. The `destroy_while_ringing` warning text, its one-time `console.warn`, the ringing "leave page?" text and the `destroy()` and `protectRinging` docs used to say the ring ended for everyone and sent the caller to voicemail; they now say this. `protectRinging` stays on by default: it keeps this tab able to answer.
- The README says the package is on npm and links to the guide.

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
