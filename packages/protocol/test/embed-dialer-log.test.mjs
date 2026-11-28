// Ported from the dashboard's tests/embed-dialer-log.test.mjs (origin/main 91bab12):
// node:test → vitest's runner; node:assert kept; imports point at the package.
// The embeddable dialer's debug log forwarding (lib/embed-dialer-log.ts):
// scrubbing, formatting, the rate limit, the loglevel plugin.
// node:test runner, Node strip-types for the .ts imports.

import { test } from 'vitest'
import assert from 'node:assert'
import {
  createLogForwarder,
  formatLogArgs,
  installLoglevelForwarding as installTwilioLogForwarding,
  LOG_MAX_CHARS,
  LOG_MAX_PER_WINDOW,
  LOG_WINDOW_MS,
  scrubLogText,
} from '../src/index.ts'

const T0 = Date.UTC(2026, 10, 25, 23, 0, 0)
// Real shapes, fake values. The JWT and the account id are joined at run time so secret
// scanners (GitHub push protection) don't mistake these fake test values for real ones.
const JWT = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCIsImN0eSI6InR3aWxpby1mcGE7dj0xIn0', 'eyJqdGkiOiJTSzEyMyIsImdyYW50cyI6e319', 'c2lnbmF0dXJlLXNpZ25hdHVyZS1zaWduYXR1cmU'].join('.')
const CALL_SID = 'CA0123456789abcdef0123456789abcdef'
const ACCOUNT_SID = 'A' + 'C0123456789abcdef0123456789abcdef'
const SESSION = '3f1c9a2e-5b7d-4c8e-9f0a-1b2c3d4e5f6a'
const SECRET = 'q8Zr4kP0vN2xT7bW9mLs3dF6hJ1yC5aE0uGiOoQwRtY'
const LAUNCH = 'Q2xhdW1kZS1sYXVuY2gtdG9rZW4tZXhhbXBsZTAwMDA'
const CALL_ID = '364575a6-1b2c-4d3e-8f90-0a1b2c3d4e5f'

function assertClean(text) {
  for (const secret of [JWT, CALL_SID, ACCOUNT_SID, SECRET, LAUNCH, 'eyJ']) {
    assert.ok(!text.includes(secret), `leaked ${secret.slice(0, 12)}… in ${text}`)
  }
}

// ---------------------------------------------------------------------------
// scrubLogText
// ---------------------------------------------------------------------------

test('scrub: a Twilio access token goes', () => {
  const out = scrubLogText(`[TwilioVoice][PStream] Sending: {"type":"listen","payload":{"token":"${JWT}"}}`)
  assertClean(out)
  assert.ok(out.startsWith('[TwilioVoice][PStream] Sending:'))
})

test('scrub: Twilio SIDs go, a call_id UUID stays', () => {
  const out = scrubLogText(`call ${CALL_SID} on ${ACCOUNT_SID} (call_id ${CALL_ID})`)
  assertClean(out)
  assert.ok(out.includes(CALL_ID))
})

test('scrub: the session credential goes', () => {
  const out = scrubLogText(`Authorization: Dialer ${SESSION}.${SECRET}`)
  assertClean(out)
  assert.ok(out.includes('Dialer [redacted]'))
})

test('scrub: URL fragments and launch tokens go', () => {
  const url = `https://ibubbl-dashboard.vercel.app/embed/dialer/${SESSION}#l=${LAUNCH}&auto=1`
  const out = scrubLogText(`loaded ${url} ok`)
  assertClean(out)
  assert.ok(out.includes(`https://ibubbl-dashboard.vercel.app/embed/dialer/${SESSION} ok`))
  assertClean(scrubLogText(`fragment #l=${LAUNCH}`))
})

test('scrub: any long base64url run goes; identifiers and phone numbers stay', () => {
  const out = scrubLogText(`secret ${SECRET} enableImprovedSignalingErrorPrecision +19175550199`)
  assertClean(out)
  assert.ok(out.includes('enableImprovedSignalingErrorPrecision'))
  assert.ok(out.includes('+19175550199'))
})

test('scrub: a line is capped', () => {
  const out = scrubLogText('x '.repeat(LOG_MAX_CHARS))
  assert.strictEqual(out.length, LOG_MAX_CHARS)
  assert.ok(out.endsWith('…'))
})

test('scrub: never throws', () => {
  assert.strictEqual(typeof scrubLogText(undefined), 'string')
  assert.strictEqual(typeof scrubLogText({ toString() { throw new Error('no') } }), 'string')
})

// ---------------------------------------------------------------------------
// formatLogArgs
// ---------------------------------------------------------------------------

test('format: strings, errors without stacks, objects as JSON', () => {
  const err = new Error('ICE failed')
  err.stack = 'at secret/path.js:1'
  const out = formatLogArgs(['[TwilioVoice][Call]', err, { code: 31005, nested: { a: 1 } }])
  assert.strictEqual(out, '[TwilioVoice][Call] Error: ICE failed {"code":31005,"nested":{"a":1}}')
})

test('format: sensitive keys are redacted at any depth', () => {
  const out = formatLogArgs([{ payload: { token: JWT, accessToken: 'abc', credential: 'x', Authorization: 'y', ok: 1 } }])
  assertClean(out)
  assert.strictEqual(out, '{"payload":{"token":"[redacted]","accessToken":"[redacted]","credential":"[redacted]","Authorization":"[redacted]","ok":1}}')
})

test('format: cycles, depth, functions and odd values never throw', () => {
  const a = { name: 'a' }
  a.self = a
  const deep = { l1: { l2: { l3: { l4: 1 } } } }
  const bad = {}
  Object.defineProperty(bad, 'boom', { enumerable: true, get() { throw new Error('getter') } })
  const out = formatLogArgs([a, deep, () => 1, 10n, Symbol('s'), undefined, null, bad])
  assert.ok(out.includes('"self":"[circular]"'), out)
  assert.ok(out.includes('"l3":"[object]"'), out)
  assert.ok(out.includes('[function]'))
  assert.ok(out.includes('"boom":"[unreadable]"'))
})

// ---------------------------------------------------------------------------
// createLogForwarder
// ---------------------------------------------------------------------------

function harness() {
  const posted = []
  const timers = []
  let t = T0
  const fwd = createLogForwarder({
    post: (m) => posted.push(m),
    now: () => t,
    schedule: (fn, ms) => timers.push({ fn, ms }),
  })
  return { fwd, posted, timers, advance: (ms) => { t += ms } }
}

test('forwarder: the message shape, scrubbed', () => {
  const { fwd, posted } = harness()
  fwd.forward('warn', ['[TwilioVoice][PStream]', 'token', JWT])
  assert.deepStrictEqual(Object.keys(posted[0]).sort(), ['at', 'level', 'message', 'protocol', 'type'])
  assert.strictEqual(posted[0].type, 'ibubbl:log')
  assert.strictEqual(posted[0].protocol, 2)
  assert.strictEqual(posted[0].level, 'warn')
  assert.strictEqual(posted[0].at, new Date(T0).toISOString())
  assertClean(posted[0].message)
})

test('forwarder: at most N per window, then one dropped line at the window end', () => {
  const { fwd, posted, timers, advance } = harness()
  for (let i = 0; i < LOG_MAX_PER_WINDOW + 5; i++) fwd.forward('error', [`line ${i}`])
  assert.strictEqual(posted.length, LOG_MAX_PER_WINDOW)
  assert.strictEqual(timers.length, 1, 'one flush scheduled, not one per drop')
  assert.strictEqual(timers[0].ms, LOG_WINDOW_MS)
  advance(LOG_WINDOW_MS)
  timers[0].fn()
  assert.strictEqual(posted.length, LOG_MAX_PER_WINDOW + 1)
  assert.match(posted.at(-1).message, /^5 dialer log lines dropped/)
  // A new window sends again, and the flushed count isn't repeated.
  fwd.forward('warn', ['after'])
  assert.strictEqual(posted.length, LOG_MAX_PER_WINDOW + 2)
  assert.strictEqual(posted.at(-1).message, 'after')
})

test('forwarder: without schedule, the dropped line goes out with the next window', () => {
  const posted = []
  let t = T0
  const fwd = createLogForwarder({ post: (m) => posted.push(m), now: () => t })
  for (let i = 0; i < LOG_MAX_PER_WINDOW + 1; i++) fwd.forward('warn', ['x'])
  t += LOG_WINDOW_MS
  fwd.forward('warn', ['next'])
  assert.deepStrictEqual(posted.slice(-2).map((m) => m.message), [
    '1 dialer log line dropped (more than 20 in 10 s)',
    'next',
  ])
})

test('forwarder: a throwing post never escapes', () => {
  const fwd = createLogForwarder({ post: () => { throw new Error('gone') }, now: () => T0 })
  assert.doesNotThrow(() => fwd.forward('error', ['x']))
})

// ---------------------------------------------------------------------------
// installTwilioLogForwarding (a fake loglevel logger)
// ---------------------------------------------------------------------------

function fakeLogger({ level = 3, withRebuild = true } = {}) {
  // loglevel: levels trace 0, debug 1, info 2, warn 3, error 4; methods below
  // the level are no-ops, the rest come from methodFactory.
  const consoleCalls = []
  const names = ['trace', 'debug', 'info', 'warn', 'error']
  const logger = {
    setLevelCalls: 0,
    methodFactory(name) {
      return (...args) => consoleCalls.push([name, ...args])
    },
    setLevel() { this.setLevelCalls += 1 },
  }
  const replace = () => {
    names.forEach((name, i) => {
      logger[name] = i < level ? () => {} : logger.methodFactory(name, level, 'twilio')
    })
  }
  if (withRebuild) logger.rebuild = replace
  replace()
  return { logger, consoleCalls }
}

test('plugin: warn and error go to the console first, then to forward; never setLevel', () => {
  const { logger, consoleCalls } = fakeLogger()
  const got = []
  assert.strictEqual(installTwilioLogForwarding(logger, (level, args) => {
    got.push([level, ...args])
    assert.strictEqual(consoleCalls.length, got.length, 'console line first')
  }), true)
  logger.warn('[TwilioVoice][Device]', 'w')
  logger.error('[TwilioVoice][Call]', 'e')
  logger.info('[TwilioVoice][Device]', 'i')
  logger.debug('[TwilioVoice][PStream]', JWT)
  assert.deepStrictEqual(got, [['warn', '[TwilioVoice][Device]', 'w'], ['error', '[TwilioVoice][Call]', 'e']])
  assert.strictEqual(consoleCalls.length, 2)
  assert.strictEqual(logger.setLevelCalls, 0)
})

test('plugin: re-installing swaps the target, never wraps twice', () => {
  const { logger, consoleCalls } = fakeLogger()
  const first = []
  const second = []
  installTwilioLogForwarding(logger, (l) => first.push(l))
  installTwilioLogForwarding(logger, (l) => second.push(l))
  logger.warn('x')
  assert.deepStrictEqual([first.length, second.length, consoleCalls.length], [0, 1, 1])
})

test('plugin: a throwing forward never reaches the SDK', () => {
  const { logger, consoleCalls } = fakeLogger()
  installTwilioLogForwarding(logger, () => { throw new Error('boom') })
  assert.doesNotThrow(() => logger.error('x'))
  assert.strictEqual(consoleCalls.length, 1)
})

test('plugin: no logger or no rebuild means false, and never throws', () => {
  assert.strictEqual(installTwilioLogForwarding(null, () => {}), false)
  assert.strictEqual(installTwilioLogForwarding({}, () => {}), false)
  const { logger } = fakeLogger({ withRebuild: false })
  assert.strictEqual(installTwilioLogForwarding(logger, () => {}), false)
})
