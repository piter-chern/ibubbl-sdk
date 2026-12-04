# @ibubbl/dialer-server

## 0.2.8

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.8; depends on `@ibubbl/dialer-protocol` 0.2.8. No code changes.

## 0.2.7

### Patch Changes

- `mintToken()` and the README list every error code: `unauthorized`; `dialer_not_enabled`, `forbidden`; `line_not_found`; `session_mismatch`, `session_ended` (mint again without `session_id`); the 422 codes `invalid_line_ids`, `invalid_default_line_id`, `line_unavailable`, `invalid_allowed_origins`, `invalid_external_user_id`, `invalid_ttl`, `validation_error`; `rate_limited`; `call_limits_unavailable`; `connection_failed`. The samples type-check under `strict`. No code changes.

## 0.2.6

### Patch Changes

- Source maps no longer embed the original source (`sourcesContent`), like `@ibubbl/dialer`'s. They still map stack traces to file and line.

## 0.2.5

### Patch Changes

- Released with `@ibubbl/dialer-protocol` 0.2.5. No changes of its own.

## 0.2.4

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.4. No changes of its own.

## 0.2.3

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.3. No changes of its own.

## 0.2.2

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.2. No changes of its own; the README says the package is on npm and links to the guide.

## 0.2.1

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.1. No changes of its own.

## 0.2.0

### Minor Changes

- Released with `@ibubbl/dialer-protocol` 0.2.0 (new error code `call_not_found`, `AllowanceLine.line_id`). No API changes of its own.

## 0.1.0

### Minor Changes

- Initial release. Server only (Node ≥ 22.14, uses your API key): `mintToken()` for the endpoint behind your page's `tokenProvider`, and `EventFeedClient` for the ordered call event feed (long poll with cursor hooks, de-duplication and backoff). `IbubblApiError` carries iBubbl's error codes. A browser bundle gets a stub that throws.
