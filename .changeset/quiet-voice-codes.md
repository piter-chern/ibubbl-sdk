---
"@ibubbl/dialer": patch
---

Debug log entries for call and device errors now carry the dialer's own error code (`code`, such as `connection_failed`) instead of the voice service's internal number. The published sourcemaps keep their mappings but no longer embed the source text.
