# iBubbl calling SDK

Make and take calls on your iBubbl lines from your own UI.

| Package | What it is |
|---|---|
| [`@ibubbl/dialer`](packages/dialer) | The browser SDK: `Dialer` and `Call`. |
| [`@ibubbl/dialer-react`](packages/dialer-react) | React bindings: `<DialerProvider>`, `useDialer()`, `useCall()`. |
| [`@ibubbl/dialer-server`](packages/dialer-server) | **Server only** (uses your API key): token minting and the ordered event feed. |
| [`@ibubbl/dialer-protocol`](packages/protocol) | Shared types and codes: call states, close reasons, error codes, calling limits. |

Status: pre-release (`0.x`), not published to npm yet. The guide and reference
live at [docs.ibubbl.com](https://docs.ibubbl.com).

## How it fits together

```
your server ── API key ──> POST /v1/dialer/tokens ──> short-lived dialer token
     │                                                        │
     └── hands the token to your page (tokenProvider) ────────┘
                                                              ▼
your page ── @ibubbl/dialer ──> calls on your iBubbl lines (outbound + inbound)
```

The API key never leaves your server. The browser only ever holds a dialer
token that lasts 15 minutes and is bound to your page's origins and the lines
you allowed.

## Examples

| Example | What it shows |
|---|---|
| [`examples/node-token-server`](examples/node-token-server) | The server behind your page's `tokenProvider` (Express + `@ibubbl/dialer-server`), plus an event-feed reader. |
| [`examples/plain-js`](examples/plain-js) | A whole dialer page in plain JavaScript (Vite). |
| [`examples/react`](examples/react) | The same in React, with `<DialerProvider>` at the app root (Vite). |

Both front-ends cover start and sound from a click, outbound with a "Calling from"
picker, inbound, mute, microphone/speaker switching and hang-up. CI builds and
type-checks all three against the packages in this repo.

## Developing

Node ≥ 22.14 and npm ≥ 11.5.1.

```bash
npm ci
npm run typecheck
npm run lint
npm run lint:deps
npm test
npm run build
npm run check:pack
npm run test:dts
npm run examples   # type-check + build the examples (after build)
npm run docs       # the API reference (TypeDoc → docs/api); fails on any warning
```

See [CLAUDE.md](CLAUDE.md) for the architecture, the import rules and the
rules every change follows.

## License

[MIT](LICENSE)
