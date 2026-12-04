# ibubbl-sdk — rules for every change

## What this is

The public iBubbl calling SDK — `@ibubbl/dialer-protocol`, `@ibubbl/dialer`,
`@ibubbl/dialer-react`, and the Node-only `@ibubbl/dialer-server`.
Public repo, MIT. **The voice provider is an implementation detail: never in public types,
error codes, messages, logs or docs. It lives only in the voice engine adapter
(`src/transport/voice-engine/`).**

## Layers and import rules (`@ibubbl/dialer`)

| # | Layer | Dir | Owns | Never |
|---|---|---|---|---|
| L-API | Public API | `src/api/` | thin `Dialer` / `Call` classes, typed event emitter, error classes, `getSnapshot`/`subscribe`; each method validates input and forwards one command to the engine | touches the voice SDK, WebRTC, `fetch`, storage or timers; holds state of its own (it reads the engine's snapshot) |
| L-FSM | Call state machine | `src/state/` | explicit finite state machines (call + dialer): states, events, a transition table, `transition(state, event) → {state, effects[]}`; built on `@ibubbl/dialer-protocol` types | does I/O, reads the clock, sets timers, imports anything but the protocol package and its own files |
| L-VT | Signaling/voice transport | `src/transport/` | the iBubbl-owned `VoiceTransport` / `VoiceCallHandle` / `AudioRoutingPort` interfaces; `src/transport/voice-engine/` = the voice engine adapter, the ONLY code that imports `@twilio/voice-sdk` (incl. #479 private-internals access + tripwire); maps the SDK's codes → protocol error codes | leaks an SDK type, code, SID or class past the adapter |
| L-MD | Media/device | `src/media/` | mic permission probe/release, audio unlock + `enableAudio()` + `audioPlayable`, ringtone on/off, input/output device listing + switching | imports the voice engine adapter (it drives the SDK's audio only through `AudioRoutingPort`) |
| L-BE | iBubbl backend client | `src/backend/` | `http.ts`, `timeouts.ts`, `token-manager.ts`, `calls-api.ts`, `beacons.ts` | knows about the voice SDK, media or the FSM |
| — | Engine (composition root) | `src/engine/` | the only place that wires layers: feeds transport/backend/media/timer events into the FSMs, executes the FSMs' effects, publishes the snapshot | imports `src/transport/voice-engine/` statically (it receives a `VoiceTransport` from `create.ts`) |
| — | Platform ports | `src/platform/` | `Clock`, `Scheduler`, `KeyValueStorage`, `TabChannel`, `PageLifecycle`, the disposal registry — interfaces + browser implementations | imports any other layer |

| From ↓ may import → | protocol | api | `create.ts` | engine | state | transport (iface) | transport/voice-engine | media | backend | platform | `@twilio/voice-sdk` |
|---|---|---|---|---|---|---|---|---|---|---|---|
| api | ✅ | ✅ | ✅ (`createEngine`) | types only | types only | types only | ❌ | types only | types only | ❌ | ❌ |
| `create.ts` | ✅ | ❌ | — | ✅ | ❌ | ✅ | dynamic `import()` only | ✅ | ✅ | ✅ | ❌ |
| engine | ✅ | ❌ | ❌ | ✅ | ✅ | ✅ | ❌ | ✅ | ✅ | ✅ | ❌ |
| state | ✅ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| transport (iface) | ✅ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| transport/voice-engine | ✅ | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ✅ | ✅ (only here) |
| media | ✅ | ❌ | ❌ | ❌ | ❌ | `audio-routing.ts` only | ❌ | ✅ | ❌ | ✅ | ❌ |
| backend | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ✅ | ❌ |
| platform | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ |
| `@ibubbl/dialer-react` | `@ibubbl/dialer-protocol` types | — only `@ibubbl/dialer` (package entry, no deep paths) — ||||||||||
| `@ibubbl/dialer-server` | `@ibubbl/dialer-protocol` only; no browser globals, no other package ||||||||||
| protocol | no runtime deps at all ||||||||||||

`src/log/` may import only `@ibubbl/dialer-protocol` (its `scrub`); every layer
except `state/` and `platform/` may import `src/log/`. The FSM stays pure: it
returns an `ignored` marker, and the engine writes the `debugLog` entry and
bumps the `ignoredEvents` counter on its behalf. `src/index.ts` re-exports
`src/api` only. The `Dialer` constructor calls `createEngine(options)` from
`create.ts`; `create.ts` never imports `api/`, so the graph stays acyclic.
One test-only edge: `@ibubbl/dialer-react`'s tests may also import
`packages/dialer/test/fakes/**`, so they drive a real `Dialer` on the same
fakes as the dialer's own tests (its source still imports only the entry).

**Run `npm run lint:deps` before every commit.** Adding a layer or an edge
needs `.dependency-cruiser.cjs` and this table changed in the same commit.

## Hard rules

- Only the voice engine adapter (`src/transport/voice-engine/**`) imports
  `@twilio/voice-sdk`, pinned exact (**2.18.3**) with tripwire tests — an SDK bump re-checks every
  private-internals use.
- The voice SDK's numeric error codes (20xxx / 31xxx / 53xxx) are named only in
  the voice engine adapter (`engine-errors.ts`): everything else, the protocol
  package included, sees protocol codes and `CallErrorFact`s. Raw codes never
  leave the adapter: logs carry the mapped protocol code too. ESLint
  (`no-restricted-syntax`) enforces it.
- `src/state/**` is pure: no clock, timers, I/O, randomness.
- No clock read or timer at import time anywhere.
- No default exports (config files that a tool reads by default export are the
  only exception, each with an eslint-disable comment saying so).
- No deep imports between packages.
- The event feed client and token minting stay in `@ibubbl/dialer-server`.
- Error codes are snake_case and match the backend.
- Never log credentials, tokens or SIDs (reuse `scrub`).

## Naming

Files kebab-case; classes/types PascalCase; interfaces have no `I` prefix;
ports end in `Port` (`AudioRoutingPort`), adapters are named by role,
never by vendor (`VoiceEngineTransport`, `engine-*.ts`); public events camelCase (`warningCleared`), wire
fields snake_case (`call_id`); unit tests `*.test.ts` next to their source,
fakes in `test/fakes/`.

## Commands

`npm ci`; `npm run typecheck`; `npm run lint` (eslint) and `npm run lint:deps`
(dependency-cruiser); `npm test` (vitest, all packages, with coverage);
`npm run build` (tsup); `npm run check:pack` (publint + attw +
`npm pack --dry-run`, and fails if a packed `package.json` is `private` or a
package is missing from `publish.yml`'s `npm publish` line, or if an unpacked tarball has a
`.map` with `sourcesContent`, an inline `data:` map, or a provider string outside
`scripts/pack-contents.mjs`'s exact, counted allowlist); `npm run test:dts` (emitted `.d.ts` + build-output
tests, run after `build`); `npm run docs` (TypeDoc → Mintlify pages, without the
internal `@ibubbl/dialer-protocol`); `npm run check:doc-leaks` (after `build` and
`docs`: no ticket `#nnn`, plan `§`, migration, `/embed/` route or provider name in
the `.d.ts` files, the generated reference or the READMEs). Node ≥ 22.14, npm ≥ 11.5.1.

## State-machine rules

- Every non-user event carries its call/attempt ids and a mismatch is dropped
  as stale.
- A user command in the wrong state throws/rejects `DialerError`
  `invalid_state` (`hangup()` on an ending call is a no-op).
- A late transport/backend/timer event is ignored, logged to `debugLog` and
  counted, never thrown (never inside the SDK's handlers).
- An ignored transition returns the same state object and no effects.
- `src/state/**` keeps 100% branch coverage (enforced by the vitest
  thresholds).
- Iterate until everything is green before committing.

## Logging rules

Log only through `src/log/` with a fixed `event` name and `fields` (no free
text, no `console.*` elsewhere — lint `no-console`); every entry is redacted:
tokens, credentials, JWTs and provider ids removed, phone numbers masked to the
last 4 digits, contact names and `external_user_id` replaced; a new log path
needs a case in the redaction test. Every backend call takes its timeout and
retry from `src/backend/timeouts.ts`.

## API rules

Every exported symbol of a package entry has TSDoc (lint-enforced); public
behaviour changes update the public-API integration tests and the generated
reference; tsconfig strictness flags stay on.

## Lifecycle rules

Register every listener/timer/track/channel in the disposal registry (the
leak test must stay at zero); every backoff is jittered; no teardown in
`beforeunload`; new error inputs get a row in the error table and its test;
the voice SDK owns ICE/reconnection — don't add our own.

## Runtime rules

- No reload recovery (a reloaded page never gets a held ring back, lab F6
  a2), so never save `connectToken`s.
- `protectRinging` arms a `beforeunload` prompt only while a call is in
  `incoming`.
- `audioPlayable` means AudioContext `running`; `audio_blocked` is a warning,
  never thrown from `accept()`.
- Page-close effects run synchronously in the same event (no `await`).
- Re-register at most once after `unregistered`.
- `getSnapshot()` is referentially stable.
- `@ibubbl/dialer-server` is server-only (API key) and is never imported by the
  browser packages or the examples' front-ends.

## Stops

No `npm publish`, tag, release or push without the user's explicit OK;
publishing only via the tag workflow (trusted publishing + provenance); never
`git add -A` (stage named files); changesets for every user-visible change;
`0.x` during the beta.
