// ESLint flat config for the whole repo. The layer rules that ESLint can see
// (restricted imports and globals) live here; the full import matrix is in
// .dependency-cruiser.cjs. See CLAUDE.md for why each rule exists.
import js from '@eslint/js'
import importX from 'eslint-plugin-import-x'
import jsdoc from 'eslint-plugin-jsdoc'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const STATE_GLOBALS = ['Date', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'queueMicrotask', 'fetch', 'window', 'document', 'navigator', 'crypto', 'performance', 'localStorage', 'sessionStorage', 'BroadcastChannel']
const BROWSER_GLOBALS = ['window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'BroadcastChannel', 'AudioContext', 'HTMLAudioElement', 'MediaStream', 'RTCPeerConnection']

const noVoiceSdk = {
  patterns: [{ group: ['@twilio/*'], message: 'Only the voice engine adapter (src/transport/voice-engine/**) may import @twilio/voice-sdk.' }],
}

/** The public surface whose exports need TSDoc: package entries and what they re-export. */
const PUBLIC_SURFACE = [
  'packages/protocol/src/**/*.ts',
  'packages/dialer/src/index.ts',
  'packages/dialer/src/api/**/*.ts',
  'packages/dialer-server/src/**/*.ts',
  'packages/dialer-react/src/**/*.{ts,tsx}',
]

// eslint-disable-next-line import-x/no-default-export -- ESLint reads the default export
export default tseslint.config(
  { ignores: ['**/dist/**', '**/coverage/**', '**/node_modules/**', 'examples/**'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['*.js', '*.cjs', '*.mjs', 'scripts/*.mjs'] },
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.es2022 },
    },
    plugins: { 'import-x': importX },
    rules: {
      'import-x/no-default-export': 'error',
      'no-console': 'error',
      'no-restricted-imports': ['error', noVoiceSdk],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'separate-type-imports' }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/no-invalid-void-type': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { ...tseslint.configs.disableTypeChecked.languageOptions, globals: { ...globals.node } },
  },
  {
    files: ['scripts/**', '**/*.config.ts', 'vitest.*.ts', '**/test/dts/**'],
    languageOptions: { globals: { ...globals.node } },
    rules: { 'no-console': 'off' },
  },
  // The one place allowed to import the voice SDK: the voice engine adapter.
  {
    files: ['packages/dialer/src/transport/voice-engine/**'],
    rules: { 'no-restricted-imports': 'off' },
  },
  // The voice SDK's numeric error codes (20xxx, 31xxx, 53xxx) are named only in the voice engine adapter: no other
  // package or layer may map, compare or emit them (user decision before 0.1.0). Raw codes reach
  // debug logs only, from the adapter, through the redactor.
  {
    files: ['packages/**/*.{ts,tsx,js,mjs,cjs}'],
    ignores: ['packages/dialer/src/transport/voice-engine/**'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: 'Literal[raw=/^[\'"`]?(20|31|53)[0-9]{3}[\'"`]?$/]',
        message: 'A voice SDK error code: only the voice engine adapter (src/transport/voice-engine/**) may name one (map it to a protocol code or CallErrorFact there).',
      }],
    },
  },
  // The one place allowed to write to the console: the default log sink.
  {
    files: ['packages/dialer/src/log/logger.ts'],
    rules: { 'no-console': 'off' },
  },
  // The state machines stay pure: no clock, timers, I/O or randomness.
  {
    files: ['packages/dialer/src/state/**'],
    rules: {
      'no-restricted-globals': ['error', ...STATE_GLOBALS.map((name) => ({ name, message: 'src/state/** is pure: the engine passes time and I/O in as events.' }))],
      'no-restricted-properties': ['error',
        { object: 'Date', property: 'now', message: 'src/state/** never reads the clock.' },
        { object: 'Math', property: 'random', message: 'src/state/** has no randomness.' },
        { object: 'performance', property: 'now', message: 'src/state/** never reads the clock.' },
      ],
    },
  },
  // Server-only package: no browser globals.
  {
    files: ['packages/dialer-server/src/**'],
    rules: {
      'no-restricted-globals': ['error', ...BROWSER_GLOBALS.map((name) => ({ name, message: '@ibubbl/dialer-server runs on Node only.' }))],
    },
  },
  // Tests: a little looser.
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/test/**/*.ts', '**/test/**/*.tsx'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-dynamic-delete': 'off',
    },
  },
  // TSDoc on every exported symbol of the public surface.
  {
    files: PUBLIC_SURFACE,
    ignores: ['**/*.test.ts', '**/*.test.tsx'],
    plugins: { jsdoc },
    rules: {
      'jsdoc/require-jsdoc': ['error', {
        publicOnly: true,
        require: { ClassDeclaration: true, FunctionDeclaration: true, MethodDefinition: true, ArrowFunctionExpression: false, FunctionExpression: false },
        contexts: [
          'ExportNamedDeclaration > VariableDeclaration',
          'ExportNamedDeclaration > TSTypeAliasDeclaration',
          'ExportNamedDeclaration > TSInterfaceDeclaration',
          'ExportNamedDeclaration > TSEnumDeclaration',
        ],
        checkConstructors: false,
        checkGetters: true,
        checkSetters: false,
      }],
      'jsdoc/require-description': ['error', { contexts: ['any'] }],
      'jsdoc/no-blank-blocks': 'error',
      'jsdoc/check-tag-names': ['error', { definedTags: ['internal', 'hidden', 'remarks', 'packageDocumentation', 'defaultValue', 'typeParam'] }],
    },
  },
  // @example on the six methods a first integrator reaches for.
  {
    files: ['packages/dialer/src/api/dialer.ts', 'packages/dialer/src/api/call.ts'],
    plugins: { jsdoc },
    rules: {
      'jsdoc/require-example': ['error', {
        contexts: [
          'ClassBody > MethodDefinition[key.name=/^(start|call|accept|hangup|mute|enableAudio)$/]',
        ],
        exemptedBy: ['internal'],
      }],
    },
  },
)
