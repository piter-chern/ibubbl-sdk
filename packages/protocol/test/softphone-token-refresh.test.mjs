// Ported from the dashboard's tests/softphone-token-refresh.test.mjs (origin/main 91bab12):
// node:test → vitest's runner; node:assert kept; imports point at the package.
// The dashboard softphone's token refresh (lib/softphone-token-refresh.ts,
// Suggested Task #456): the retry loop driven with fakes, and the schedule it
// shares with the embedded dialer. node:test runner, Node strip-types for the
// .ts imports.

import { test } from 'vitest'
import assert from 'node:assert/strict'
import { refreshTokenWithRetry, TOKEN_REFRESH_LEAD_MS } from '../src/index.ts'

// The dashboard softphone's schedule (lib/embed-dialer-core.ts), as a test stand-in.
const TOKEN_RETRY_DELAYS_MS = [5_000, 15_000, 30_000]

// A run against fakes. `outcomes` lists each fetch's result in order: a
// string is a token, anything else is thrown.
function harness(outcomes, { updateThrows = false, aliveUntilWait = Infinity } = {}) {
  const log = { fetches: 0, updates: [], waits: [], health: [] }
  let alive = true
  const deps = {
    delays: TOKEN_RETRY_DELAYS_MS,
    fetchToken: async () => {
      const next = outcomes[log.fetches++]
      if (typeof next === 'string') return next
      throw next ?? new Error('no more outcomes')
    },
    updateToken: (token) => {
      if (updateThrows) throw new Error('InvalidStateError')
      log.updates.push(token)
    },
    wait: async (ms) => {
      log.waits.push(ms)
      if (log.waits.length >= aliveUntilWait) alive = false
    },
    alive: () => alive,
    onHealth: (h, err) => log.health.push(err ? [h, err.message] : h),
  }
  return { log, run: () => refreshTokenWithRetry(deps) }
}

const fail = (m = 'Access token request failed (502).') => new Error(m)

test('first try works: one fetch, no wait, ends ok', async () => {
  const { log, run } = harness(['tok-1'])
  assert.equal(await run(), 'ok')
  assert.deepEqual(log, { fetches: 1, updates: ['tok-1'], waits: [], health: ['ok'] })
})

test('one blip: retried after 5 s, never shows reconnecting', async () => {
  const { log, run } = harness([fail(), 'tok-2'])
  assert.equal(await run(), 'ok')
  assert.deepEqual(log.waits, [5_000])
  assert.deepEqual(log.health, ['ok'])
  assert.deepEqual(log.updates, ['tok-2'])
})

test('two failures: reconnecting after the second, then ok', async () => {
  const { log, run } = harness([fail(), fail(), 'tok-3'])
  assert.equal(await run(), 'ok')
  assert.deepEqual(log.waits, [5_000, 15_000])
  assert.deepEqual(log.health, ['reconnecting', 'ok'])
})

test('every attempt fails: four fetches, 5/15/30 s apart, ends offline with the last error', async () => {
  const { log, run } = harness([fail('a'), fail('b'), fail('c'), fail('d')])
  assert.equal(await run(), 'offline')
  assert.equal(log.fetches, 4)
  assert.deepEqual(log.waits, [5_000, 15_000, 30_000])
  assert.deepEqual(log.health, ['reconnecting', 'reconnecting', ['offline', 'd']])
  assert.deepEqual(log.updates, [])
})

test('updateToken throwing counts as a failed attempt', async () => {
  const { log, run } = harness(['t1', 't2', 't3', 't4'], { updateThrows: true })
  assert.equal(await run(), 'offline')
  assert.equal(log.fetches, 4)
  assert.deepEqual(log.health.at(-1), ['offline', 'InvalidStateError'])
})

test('unmounted during a wait: stops, no further fetch, no report', async () => {
  const { log, run } = harness([fail(), fail(), 'never'], { aliveUntilWait: 1 })
  assert.equal(await run(), 'stopped')
  assert.equal(log.fetches, 1)
  assert.deepEqual(log.health, [])
  assert.deepEqual(log.updates, [])
})

test('unmounted while the fetch was in flight: the token is never applied', async () => {
  let alive = true
  const updates = []
  const health = []
  const result = await refreshTokenWithRetry({
    delays: TOKEN_RETRY_DELAYS_MS,
    fetchToken: async () => { alive = false; return 'late' },
    updateToken: (t) => updates.push(t),
    wait: async () => {},
    alive: () => alive,
    onHealth: (h) => health.push(h),
  })
  assert.equal(result, 'stopped')
  assert.deepEqual(updates, [])
  assert.deepEqual(health, [])
})

test('schedule: every retry lands before the old token expires', () => {
  assert.deepEqual([...TOKEN_RETRY_DELAYS_MS], [5_000, 15_000, 30_000])
  const total = TOKEN_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0)
  assert.ok(total < TOKEN_REFRESH_LEAD_MS, `${total} ms of retries must fit in the ${TOKEN_REFRESH_LEAD_MS} ms lead`)
  assert.equal(TOKEN_REFRESH_LEAD_MS, 60_000)
})

// (The dead-token codes test moved to @ibubbl/dialer's voice engine error table:
// packages/dialer/src/transport/voice-engine/engine.test.ts.)
