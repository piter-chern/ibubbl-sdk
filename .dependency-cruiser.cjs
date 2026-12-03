// The import matrix of CLAUDE.md / plan §6A, one forbidden rule per ❌ cell.
// Run: npm run lint:deps. Adding a layer or an edge needs this file and the
// CLAUDE.md table changed in the same commit.

const D = '^packages/dialer/src/'
const API = `${D}api/`
const CREATE = `${D}create\\.ts$`
const INDEX = `${D}index\\.ts$`
const ENGINE = `${D}engine/`
const STATE = `${D}state/`
const TRANSPORT_IFACE = `${D}transport/[^/]+$`
const AUDIO_ROUTING = `${D}transport/audio-routing\\.ts$`
const VOICE_ENGINE = `${D}transport/voice-engine/`
const MEDIA = `${D}media/`
const BACKEND = `${D}backend/`
const PLATFORM = `${D}platform/`
const LOG = `${D}log/`
const PROTOCOL = '^packages/protocol/'
const DIALER_PKG = '^packages/dialer/'
const REACT_PKG = '^packages/dialer-react/'
const SERVER_PKG = '^packages/dialer-server/'
const VOICE_SDK = '(^|/)node_modules/@twilio/'
const TESTS = '(\\.test\\.tsx?$|/test/)'

/** A forbidden edge from one layer to others. */
const forbid = (name, comment, from, to) => ({ name, comment, severity: 'error', from, to })

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // ---- graph-wide -------------------------------------------------------
    forbid('no-circular', 'Import cycles make the layer order meaningless.', {}, { circular: true }),
    { ...forbid('no-orphans', 'A source module nothing imports is dead code (turned on after P1).',
      { orphan: true, pathNot: [TESTS, '\\.d\\.ts$', '(^|/)tsup\\.config\\.ts$', '(^|/)vitest[^/]*\\.ts$', '\\.(c|m)?js$', `${D}index\\.ts$`, '^packages/[^/]+/src/index\\.ts$', '^packages/dialer-server/src/browser-stub\\.ts$'] },
      {}), severity: 'error' },
    forbid('voice-sdk-only-in-adapter', '@twilio/voice-sdk is imported only by the voice engine adapter (src/transport/voice-engine/**).',
      { pathNot: [VOICE_ENGINE, TESTS] }, { path: VOICE_SDK }),
    forbid('voice-sdk-only-in-adapter-tests', 'Tests outside the voice engine adapter never load @twilio/voice-sdk either.',
      { path: TESTS, pathNot: [VOICE_ENGINE, '^packages/dialer/test/dts/'] }, { path: VOICE_SDK, dependencyTypesNot: ['type-only'] }),

    // ---- index.ts: re-exports src/api only --------------------------------
    forbid('index-only-api', 'src/index.ts re-exports src/api only.',
      { path: INDEX }, { path: D, pathNot: [API] }),

    // ---- api ----------------------------------------------------------------
    forbid('api-not-voice-engine', 'api never touches the voice engine adapter.', { path: API }, { path: VOICE_ENGINE }),
    forbid('api-not-platform', 'api never touches platform ports.', { path: API }, { path: PLATFORM }),
    forbid('api-types-only', 'api imports engine/state/transport/media/backend for types only.',
      { path: API }, { path: [ENGINE, STATE, TRANSPORT_IFACE, MEDIA, BACKEND], dependencyTypesNot: ['type-only'] }),

    // ---- create.ts ------------------------------------------------------------
    forbid('create-not-api', 'create.ts never imports api/ (the Dialer imports create.ts).', { path: CREATE }, { path: API }),
    forbid('create-not-state', 'create.ts does not reach into the state machines.', { path: CREATE }, { path: STATE }),
    forbid('create-voice-engine-dynamic-only', 'create.ts loads the voice engine adapter only with a dynamic import().',
      { path: CREATE }, { path: VOICE_ENGINE, dynamic: false }),

    // ---- engine -----------------------------------------------------------------
    forbid('engine-not-api', 'engine never imports api/.', { path: ENGINE }, { path: [API, CREATE] }),
    forbid('engine-not-voice-engine', 'engine receives a VoiceTransport; it never imports the voice engine adapter.', { path: ENGINE }, { path: VOICE_ENGINE }),

    // ---- state: protocol + itself only ------------------------------------------------
    forbid('state-pure', 'src/state/** imports only @ibubbl/dialer-protocol and its own files.',
      { path: STATE, pathNot: [TESTS] }, { pathNot: [STATE, PROTOCOL] }),

    // ---- transport interfaces: protocol + themselves ---------------------------------
    forbid('transport-iface-pure', 'The transport interfaces import only protocol and each other.',
      { path: TRANSPORT_IFACE, pathNot: [TESTS] }, { pathNot: [TRANSPORT_IFACE, PROTOCOL] }),

    // ---- the voice engine adapter -----------------------------------------------------
    forbid('voice-engine-adapter-scope', 'The voice engine adapter imports protocol, transport interfaces, itself, platform, log and the SDK only.',
      { path: VOICE_ENGINE, pathNot: [TESTS] }, { pathNot: [PROTOCOL, TRANSPORT_IFACE, VOICE_ENGINE, PLATFORM, LOG, VOICE_SDK] }),

    // ---- media --------------------------------------------------------------------------
    forbid('media-scope', 'media imports protocol, itself, platform, log and transport/audio-routing.ts only.',
      { path: MEDIA, pathNot: [TESTS] }, { pathNot: [PROTOCOL, MEDIA, PLATFORM, LOG, AUDIO_ROUTING] }),

    // ---- backend --------------------------------------------------------------------------
    forbid('backend-scope', 'backend imports protocol, itself, platform and log only.',
      { path: BACKEND, pathNot: [TESTS] }, { pathNot: [PROTOCOL, BACKEND, PLATFORM, LOG] }),

    // ---- platform -------------------------------------------------------------------------
    forbid('platform-isolated', 'platform imports nothing but itself.',
      { path: PLATFORM, pathNot: [TESTS] }, { pathNot: [PLATFORM] }),

    // ---- log ----------------------------------------------------------------------------------
    forbid('log-scope', 'src/log/ imports only @ibubbl/dialer-protocol (its scrub) and itself.',
      { path: LOG, pathNot: [TESTS] }, { pathNot: [LOG, PROTOCOL] }),
    forbid('no-log-in-state-platform', 'state/ and platform/ never log.', { path: [STATE, PLATFORM] }, { path: LOG }),

    // ---- packages -----------------------------------------------------------------------------
    // Its tsup.config.ts is build tooling, never shipped: it may use node:fs/node:path (the
    // sourcemap strip, audit L22) like the other packages' configs.
    forbid('protocol-no-deps', '@ibubbl/dialer-protocol has no runtime dependencies at all.',
      { path: PROTOCOL, pathNot: [TESTS, '(^|/)tsup\\.config\\.ts$'] }, { pathNot: [PROTOCOL] }),
    forbid('dialer-not-other-packages', '@ibubbl/dialer never imports the react or server packages.',
      { path: DIALER_PKG }, { path: [REACT_PKG, SERVER_PKG] }),
    forbid('react-entry-only', '@ibubbl/dialer-react imports only the @ibubbl/dialer package entry.',
      { path: REACT_PKG, pathNot: [TESTS] }, { path: ['^packages/(dialer|dialer-server)/'], pathNot: [INDEX] }),
    forbid('react-tests-entry-or-fakes', "@ibubbl/dialer-react's tests import the @ibubbl/dialer entry and its test fakes (packages/dialer/test/fakes/**) only.",
      { path: [`${REACT_PKG}test/`, `${REACT_PKG}src/.*\\.test\\.tsx?$`] }, { path: ['^packages/(dialer|dialer-server)/'], pathNot: [INDEX, '^packages/dialer/test/fakes/'] }),
    forbid('react-protocol-types-only', '@ibubbl/dialer-react uses @ibubbl/dialer-protocol for types only.',
      { path: REACT_PKG }, { path: PROTOCOL, dependencyTypesNot: ['type-only'] }),
    forbid('server-protocol-only', '@ibubbl/dialer-server depends only on @ibubbl/dialer-protocol.',
      { path: SERVER_PKG }, { path: [DIALER_PKG, REACT_PKG] }),
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: ['(^|/)dist/', '(^|/)coverage/', '(^|/)node_modules/\\.'] },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.tsx', '.js', '.d.ts'],
    },
    reporterOptions: { text: { highlightFocused: true } },
  },
}
