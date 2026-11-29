---
'@ibubbl/dialer': patch
'@ibubbl/dialer-protocol': patch
---

First-integrator review fixes:

- An outbound `call.id` is now filled by `open` at the latest (the lookup by attempt is retried when the call isn't recorded yet, and asked again at `open`), and is kept in `closed`.
- The `no_audio` warning no longer fires on calls with working audio (ringback before the answer was mistaken for the call's audio), and it clears as soon as audio flows.
- `liveCalls` lists this tab's own answered call at once; other tabs' calls come from a 30 s poll.
- New exports: `CALL_WARNINGS` and `DIALER_WARNINGS` (every warning with its meaning and a suggested UI), `CallWarningName`, `DialerWarningName`, `WarningInfo`, `LimitReachedInfo`, `AudioInfo`, `TokenRefreshFailedInfo` and `LineCandidate`. Every `LinePreview` field is documented.
- `MintTokenResponse` matches the published API: `play_incoming_ringtone`, `debug_log` and a required `session_expires_at`.
