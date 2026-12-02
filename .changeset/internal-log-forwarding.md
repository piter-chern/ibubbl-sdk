---
"@ibubbl/dialer-protocol": patch
---

`installLoglevelForwarding` and `LoglevelLike` are now internal. They were only ever used by `@ibubbl/dialer` itself, so they are no longer in the public types or the SDK reference. The runtime export stays for `@ibubbl/dialer`.
