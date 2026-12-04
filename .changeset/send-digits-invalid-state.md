---
"@ibubbl/dialer-protocol": patch
"@ibubbl/dialer": patch
---

`call.sendDigits()` with anything but 1–32 of 0-9 * # w now throws `invalid_state` (nothing is sent), like the SDK's other argument checks. It used to throw `request_refused`, which means iBubbl refused a request.
