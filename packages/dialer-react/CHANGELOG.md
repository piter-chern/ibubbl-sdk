# @ibubbl/dialer-react

## 0.2.8

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.8 (typed warning lists on the call and dialer snapshots `useCall()` / `useDialer()` return). Needs `@ibubbl/dialer` ^0.2.8. No code changes.

## 0.2.7

### Patch Changes

- README: the `tokenProvider` sample is typed (`TokenRequest` / `TokenResponse`), checks `res.ok` and keeps your server's error code; incoming calls are keyed by `call.getSnapshot().ref`. The samples type-check under `strict`. Needs `@ibubbl/dialer` ^0.2.7. No code changes.

## 0.2.6

### Patch Changes

- Source maps no longer embed the original source (`sourcesContent`), like `@ibubbl/dialer`'s. They still map stack traces to file and line.
- Released with `@ibubbl/dialer` 0.2.6 (peer `^0.2.6`): upgrade both together.

## 0.2.5

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.5 (peer `^0.2.5`): upgrade both together. No changes of its own.

## 0.2.4

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.4, which it now needs (peer `^0.2.4`): upgrade both together. No API changes of its own.

## 0.2.3

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.3, which it now needs (peer `^0.2.3`): upgrade both together. No API changes of its own.

## 0.2.2

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.2, which it now needs (peer `^0.2.2`): upgrade both together. No API changes of its own.
- Docs: unmounting `<DialerProvider>` while a call rings drops that call from this page only; other tabs and the dashboard keep ringing (the `<DialerProvider>` docs and README used to say it ended the ring for everyone and sent the caller to voicemail). The README says the package is on npm and links to the guide.

## 0.2.1

### Patch Changes

- Released with `@ibubbl/dialer` 0.2.1, which it now needs (peer `^0.2.1`): upgrade both together. No API changes of its own.

## 0.2.0

### Minor Changes

- Released with `@ibubbl/dialer` 0.2.0, which it now needs (peer `^0.2.0`): upgrade both together. No API changes of its own.

## 0.1.0

### Minor Changes

- Initial release. React bindings for `@ibubbl/dialer`: `<DialerProvider>` (mount it once at your app's root), `useDialer()` and `useCall(call)`. React 18 or 19; Strict Mode and server rendering are safe.
