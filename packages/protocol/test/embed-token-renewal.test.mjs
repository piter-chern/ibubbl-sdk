// Ported from the dashboard's tests/embed-token-renewal.test.mjs (origin/main 91bab12):
// node:test → vitest's runner; node:assert kept; imports point at the package.
// The embeddable dialer's token renewal (lib/embed-token-renewal.ts), driven
// with the real refreshTokenWithRetry (lib/softphone-token-refresh.ts, which
// it must not change) and fake timers.

import { test } from 'vitest'
import assert from 'node:assert'
import { createTokenRenewal, RATE_LIMIT_WAIT_MS, refreshTokenWithRetry, SLOW_LANE_MS } from '../src/index.ts'

// The embedded dialer's schedule and error class (dashboard lib/embed-dialer-core.ts,
// lib/embed-dialer-api.ts), as test stand-ins: the renewal takes both as parameters.
const TOKEN_RETRY_DELAYS_MS = [5_000, 15_000, 30_000]
class EmbedApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

/** outcomes: per fetch, a token string or an Error to throw. */
function rig(outcomes, { fatalCodes = ['session_ended'], alive = () => true } = {}) {
  const log = []
  const timers = []
  let fetches = 0
  const renewal = createTokenRenewal({
    refresh: refreshTokenWithRetry,
    delays: TOKEN_RETRY_DELAYS_MS,
    fetchToken: async () => {
      const next = outcomes[Math.min(fetches, outcomes.length - 1)]
      fetches += 1
      log.push(`fetch${fetches}`)
      if (next instanceof Error) throw next
      return next
    },
    updateToken: (t) => log.push(`update:${t}`),
    alive: () => alive(),
    isFatal: (err) => err instanceof EmbedApiError && fatalCodes.includes(err.code),
    isRateLimited: (err) => err instanceof EmbedApiError && err.status === 429,
    onHealth: (h) => log.push(`health:${h}`),
    onFailure: (err, ms) => log.push(`fail:${err.status}:${ms}`),
    setTimer: (fn, ms) => timers.push({ fn, ms }),
  })
  const fire = async () => {
    await flush()
    const t = timers.shift()
    assert.ok(t, 'a timer is pending')
    t.fn()
    await flush()
    return t.ms
  }
  return { renewal, log, timers, fire, fetches: () => fetches }
}

const e503 = () => new EmbedApiError(503, null, 'x')
const net = () => new EmbedApiError(0, 'network_error', 'x')

test('T5: 503, 503, then a token: reconnecting after the 2nd failure, ok after the update', async () => {
  const r = rig([e503(), e503(), 'tok'])
  r.renewal.run()
  assert.strictEqual(await r.fire(), 5_000)
  assert.strictEqual(await r.fire(), 15_000)
  assert.deepStrictEqual(r.log, ['fetch1', 'fail:503:5000', 'fetch2', 'fail:503:15000', 'health:reconnecting', 'fetch3', 'update:tok', 'health:ok'])
  assert.strictEqual(r.renewal.isRunning(), false)
  assert.strictEqual(r.timers.length, 0)
})

test('a fatal refusal stops at once: no onFailure, no health, no retry, and run() stays dead', async () => {
  const r = rig([new EmbedApiError(401, 'session_ended', 'x'), 'tok'])
  r.renewal.run()
  await flush()
  assert.deepStrictEqual(r.log, ['fetch1'])
  assert.strictEqual(r.timers.length, 0)
  assert.strictEqual(r.renewal.isRunning(), false)
  r.renewal.run()
  await flush()
  assert.strictEqual(r.fetches(), 1, 'sticky')
})

test('a fatal refusal mid-schedule stops before the next wait', async () => {
  const r = rig([e503(), new EmbedApiError(401, 'session_ended', 'x'), 'tok'])
  r.renewal.run()
  await r.fire()
  assert.deepStrictEqual(r.log, ['fetch1', 'fail:503:5000', 'fetch2'])
  assert.strictEqual(r.timers.length, 0)
})

test('the fast lane used up -> offline once, then one attempt a minute until one works', async () => {
  const r = rig([net(), net(), net(), net(), net(), 'tok'])
  r.renewal.run()
  const waits = []
  for (let i = 0; i < 4; i++) waits.push(await r.fire())
  assert.deepStrictEqual(waits, [5_000, 15_000, 30_000, SLOW_LANE_MS], '5/15/30 then the slow lane')
  assert.deepStrictEqual(r.log.filter((l) => l.startsWith('fail')), ['fail:0:5000', 'fail:0:15000', 'fail:0:30000', 'fail:0:60000', 'fail:0:60000'],
    'the last fast attempt already reports the slow lane’s wait')
  assert.ok(r.log.includes('health:offline'))
  assert.strictEqual(await r.fire(), SLOW_LANE_MS)
  assert.deepStrictEqual(r.log.slice(-2), ['update:tok', 'health:ok'])
  assert.strictEqual(r.renewal.isRunning(), false)
})

test('run() while waiting cuts the wait short (the network came back); run() while idle starts one', async () => {
  const r = rig([net(), net(), net(), net(), 'tok'])
  r.renewal.run()
  for (let i = 0; i < 3; i++) await r.fire()
  await flush()
  assert.strictEqual(r.timers.at(-1).ms, SLOW_LANE_MS, 'sleeping in the slow lane')
  r.renewal.run() // 'online'
  await flush()
  await flush()
  assert.deepStrictEqual(r.log.slice(-2), ['update:tok', 'health:ok'])
  assert.strictEqual(r.renewal.isRunning(), false)
  // Idle: run() starts a fresh renewal (a token-dead error, the next tokenWillExpire).
  r.renewal.run()
  await flush()
  assert.strictEqual(r.fetches(), 6)
})

test('a 429 makes the next wait at least a minute', async () => {
  const r = rig([new EmbedApiError(429, 'rate_limited', 'x'), 'tok'])
  r.renewal.run()
  await flush()
  assert.deepStrictEqual(r.log, ['fetch1', `fail:429:${RATE_LIMIT_WAIT_MS}`])
  assert.strictEqual(await r.fire(), RATE_LIMIT_WAIT_MS)
  assert.deepStrictEqual(r.log.slice(-2), ['update:tok', 'health:ok'])
})

test('a destroyed Device (alive false) stops without another fetch or report', async () => {
  let up = true
  const r = rig([e503(), 'tok'], { alive: () => up })
  r.renewal.run()
  await flush()
  up = false
  await r.fire()
  assert.deepStrictEqual(r.log, ['fetch1', 'fail:503:5000'])
  r.renewal.run()
  await flush()
  assert.strictEqual(r.fetches(), 1)
})

test('one renewal at a time: a second run() during a fetch starts nothing', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let fetches = 0
  const renewal = createTokenRenewal({
    refresh: refreshTokenWithRetry,
    delays: TOKEN_RETRY_DELAYS_MS,
    fetchToken: async () => { fetches += 1; await gate; return 'tok' },
    updateToken: () => {},
    alive: () => true,
    isFatal: () => false,
    isRateLimited: () => false,
    onHealth: () => {},
    onFailure: () => {},
    setTimer: () => {},
  })
  renewal.run()
  renewal.run()
  renewal.run()
  release()
  await flush()
  assert.strictEqual(fetches, 1)
})
