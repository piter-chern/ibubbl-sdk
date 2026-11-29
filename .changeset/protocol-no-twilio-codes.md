---
'@ibubbl/dialer-protocol': minor
'@ibubbl/dialer': patch
---

`@ibubbl/dialer-protocol` no longer knows Twilio's error codes (breaking, before 0.1.0):

- Removed `errorForTwilio`, `isCallOutcomeCode`, the `twilio_code` field of `DialerErrorMessage` and `twilioCode` in `ErrorExtras`.
- `closeReason`'s `error` fact is now `{ cause, code, beforeEnd }`: a `CallErrorCause` (`busy`, `no_answer`, `hangup_unclear`, `failed`) and a stable `DialerErrorCode`, classified by the voice adapter.
- `createCallTracker` takes an optional `classifyError`.

`@ibubbl/dialer`'s Twilio adapter now owns that mapping (`classifyTwilioError`, `isCallOutcomeCode`) and logs raw Twilio codes at debug level only, redacted. Public behaviour and close reasons are unchanged.
