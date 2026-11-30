---
'@ibubbl/dialer-protocol': minor
---

`AllowanceLine` has a new field, `line_id: string | null`: the line's ID (the oldest of your lines with this number if several share it), to match against `dialer.lines[].id`. It is null, or absent, from a backend that doesn't send it; `readAllowance()` accepts both.
