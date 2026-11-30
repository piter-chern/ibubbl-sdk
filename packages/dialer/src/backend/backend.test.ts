import { describe, expect, test } from 'vitest'
import { FakeBackend } from '../../test/fakes/fake-backend.js'
import { createFakePlatform } from '../../test/fakes/fake-platform.js'
import { createLog, silentLog } from '../log/logger.js'
import type { Log, LogEntry, LogLevelName } from '../log/logger.js'
import { DisposalRegistry } from '../platform/disposables.js'
import { createBeacons } from './beacons.js'
import { createCallsApi } from './calls-api.js'
import { createHttp, errorDetail, mapHttpFailure, parseRetryAfter } from './http.js'
import { TIMEOUTS } from './timeouts.js'
import type { BackendCall } from './timeouts.js'
import { createTokenManager } from './token-manager.js'
import type { TokenEvent } from './token-manager.js'
import { BackendError } from './types.js'

const NOW = Date.UTC(2026, 10, 28, 12, 0, 0)
const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n] ?? null })

function rig(log: Log = silentLog) {
  const fp = createFakePlatform()
  const backend = new FakeBackend(fp.fetch, fp.scheduler)
  const registry = new DisposalRegistry()
  const http = createHttp({ baseUrl: 'https://api.test/', fetch: fp.platform.fetch, scheduler: fp.platform.scheduler, clock: fp.platform.clock, log })
  const api = createCallsApi({ http, credential: () => 't_cred.secret', scheduler: fp.platform.scheduler, registry, random: () => 0.5, log })
  return { ...fp, backend, registry, http, api }
}

describe('the HTTP rows of the error table', () => {
  test.each([
    [0, null, 'call', 'connection_failed'],
    [401, { detail: { error: 'invalid_credential' } }, 'call', 'session_ended'],
    [401, null, 'token', 'session_ended'],
    [429, { detail: { error: 'rate_limited' } }, 'call', 'rate_limited'],
    [429, { detail: { error: 'call_limit_reached', retry_in_s: 30 } }, 'call', 'call_limit_reached'],
    [429, { detail: { error: 'token_call_limit' } }, 'call', 'token_call_limit'],
    [500, null, 'token', 'token_unavailable'],
    [503, { detail: { error: 'suppression_unavailable', message: 'x' } }, 'call', 'suppression_unavailable'],
    [503, { detail: { error: 'call_limits_unavailable' } }, 'call', 'call_failed'],
    [500, { detail: { error: 'twilio_voice_not_configured' } }, 'token', 'token_unavailable'],
    [502, { detail: { error: 'whatever' } }, 'call', 'call_failed'],
    [422, { detail: { error: 'line_not_allowed' } }, 'call', 'line_not_allowed'],
    [422, { detail: { error: 'number_suppressed' } }, 'call', 'number_suppressed'],
    [409, { detail: { error: 'idempotency_key_used', call_id: 'c1' } }, 'call', 'idempotency_key_used'],
    [403, { detail: { error: 'origin_not_allowed' } }, 'token', 'origin_not_allowed'],
    [422, { detail: { error: 'something_unmapped' } }, 'call', 'request_refused'],
    [404, null, 'call', 'dialer_not_enabled'],
  ] as const)('%i %j (%s) → %s', (status, body, kind, want) => {
    expect(mapHttpFailure(status, body, null, kind, NOW).code).toBe(want)
  })

  // A route that names one call (subject 'call'): only iBubbl's own not_found is call_not_found.
  test.each([
    [404, { detail: { error: 'not_found', message: 'No recent call of yours with that id.' } }, 'call', 'call', 'call_not_found'],
    [404, { detail: { error: 'not_found' } }, 'call', undefined, 'dialer_not_enabled'],
    [404, { detail: { error: 'not_found' } }, 'token', undefined, 'dialer_not_enabled'],
    [404, { detail: 'Not Found' }, 'call', 'call', 'dialer_not_enabled'],
    [404, null, 'call', 'call', 'dialer_not_enabled'],
    [404, { detail: { error: 'line_not_found' } }, 'call', 'call', 'line_not_found'],
    [401, { detail: { error: 'session_ended' } }, 'call', 'call', 'session_ended'],
    [422, { detail: { error: 'not_found' } }, 'call', 'call', 'dialer_not_enabled'],
  ] as const)('%i %j (%s, subject %s) → %s', (status, body, kind, subject, want) => {
    expect(mapHttpFailure(status, body, null, kind, NOW, subject).code).toBe(want)
  })

  test('retry hints: call_limit_reached retry_in_s / retry_at; 429 Retry-After seconds or date; 503 too', () => {
    expect(mapHttpFailure(429, { detail: { error: 'call_limit_reached', retry_in_s: 30 } }, null, 'call', NOW).retryAfterMs).toBe(30_000)
    expect(mapHttpFailure(429, { detail: { error: 'call_limit_reached', retry_at: '2026-11-28T12:01:00Z' } }, null, 'call', NOW).retryAfterMs).toBe(60_000)
    expect(mapHttpFailure(429, { detail: { error: 'rate_limited' } }, headers({ 'Retry-After': '12' }), 'call', NOW).retryAfterMs).toBe(12_000)
    expect(mapHttpFailure(429, { detail: { error: 'rate_limited', retry_in_s: 7 } }, null, 'call', NOW).retryAfterMs).toBe(7_000)
    expect(mapHttpFailure(503, null, headers({ 'Retry-After': 'Sat, 28 Nov 2026 12:00:20 GMT' }), 'token', NOW).retryAfterMs).toBe(20_000)
    expect(mapHttpFailure(422, { detail: { error: 'x' } }, null, 'call', NOW).retryAfterMs).toBeNull()
    expect(parseRetryAfter(null, NOW)).toBeNull()
    expect(parseRetryAfter('soon', NOW)).toBeNull()
  })

  test('X-Request-Id, message and detail are kept', () => {
    const e = mapHttpFailure(422, { detail: { error: 'line_unusable', message: 'Pick another line.', candidate: 'line_2' } }, headers({ 'X-Request-Id': 'req_1' }), 'call', NOW)
    expect([e.requestId, e.message, e.detail?.['candidate']]).toEqual(['req_1', 'Pick another line.', 'line_2'])
    expect(errorDetail('nope')).toBeNull()
    expect(errorDetail({ error: 'flat' })).toEqual({ error: 'flat' })
  })

  test('a CORS-less 500 (fetch throws) is a retryable connection_failed', async () => {
    const r = rig()
    r.fetch.route('POST /lines/for', () => 'network-error')
    await expect(r.api.linesFor('+1')).rejects.toMatchObject({ code: 'connection_failed', status: 0 })
  })

  test('requests carry the dialer credential, omit cookies, and keepalive only for /calls/end', async () => {
    const r = rig()
    await r.api.linesFor('+13475550100')
    r.api.end({ call_id: 'c1' })
    await r.scheduler.advance(0)
    const lines = r.fetch.requests.find((q) => q.path === '/lines/for')
    const end = r.fetch.requests.find((q) => q.path === '/calls/end')
    expect(lines?.headers['Authorization']).toBe('Dialer t_cred.secret')
    expect(lines?.keepalive).toBe(false)
    expect(end?.keepalive).toBe(true)
    expect(end?.body).toEqual({ call_id: 'c1' })
  })
})

describe('the timeout table, one test per entry', () => {
  test('the table has exactly the backend calls the SDK makes', () => {
    expect(Object.keys(TIMEOUTS).sort()).toEqual(['answered', 'callByAttempt', 'callDetails', 'end', 'linesFor', 'live', 'outcome', 'prepare', 'release', 'token', 'tokenProvider'])
  })

  const timesOut = async (call: BackendCall, run: (r: ReturnType<typeof rig>) => Promise<unknown>, route: string) => {
    const r = rig()
    r.fetch.route(route, () => 'hang')
    const p = run(r)
    p.catch(() => {})
    const ms = TIMEOUTS[call].timeoutMs ?? 0
    await r.scheduler.advance(ms - 1)
    let settled = false
    void p.then(() => (settled = true), () => (settled = true))
    await r.scheduler.advance(0)
    expect(settled, `${call} settled before ${ms} ms`).toBe(false)
    await r.scheduler.advance(1)
    await expect(p).rejects.toMatchObject({ code: 'connection_failed' })
  }

  test('prepare: 10 s, no automatic retry', async () => {
    expect(TIMEOUTS.prepare).toEqual({ timeoutMs: 10_000, retry: { kind: 'none' } })
    await timesOut('prepare', (r) => r.api.prepare({ to: '+1', idempotency_key: 'k' }), 'POST /calls/prepare')
    const r = rig()
    r.fetch.route('POST /calls/prepare', () => 'network-error')
    await expect(r.api.prepare({ to: '+1', idempotency_key: 'k' })).rejects.toBeInstanceOf(BackendError)
    expect(r.fetch.count('POST /calls/prepare')).toBe(1)
  })

  test('linesFor: 5 s, no retry', async () => {
    expect(TIMEOUTS.linesFor).toEqual({ timeoutMs: 5_000, retry: { kind: 'none' } })
    await timesOut('linesFor', (r) => r.api.linesFor('+1'), 'POST /lines/for')
  })

  test('live: 5 s, no retry', async () => {
    expect(TIMEOUTS.live).toEqual({ timeoutMs: 5_000, retry: { kind: 'none' } })
    await timesOut('live', (r) => r.api.live(), 'GET /calls/live')
  })

  test('callDetails: 5 s, once after 1 s on a transient failure, never on a refusal', async () => {
    expect(TIMEOUTS.callDetails).toEqual({ timeoutMs: 5_000, retry: { kind: 'once', afterMs: 1_000 } })
    const r = rig()
    let n = 0
    r.fetch.route('GET /calls/*', () => (++n === 1 ? 'network-error' : { status: 200, body: { id: 'c1', direction: 'inbound', line_id: null, line_number: null, contact_name: null, status: 'x' } }))
    const p = r.api.callDetails({ callId: 'c1' }, 'call:x')
    await r.scheduler.advance(999)
    expect(n).toBe(1)
    await r.scheduler.advance(1)
    await expect(p).resolves.toMatchObject({ id: 'c1' })
    r.fetch.route('GET /calls/*', () => ({ status: 404, body: { detail: { error: 'not_found' } } }))
    await expect(r.api.callDetails({ callId: 'c9' }, 'call:x')).resolves.toBeNull()
    expect(r.fetch.requests.filter((q) => q.path === '/calls/c9')).toHaveLength(1)
  })

  test('callByAttempt (F10): 5 s; a 404 (no call yet) and transient failures retry at 1 / 2 / 4 / 8 s, then give up', async () => {
    expect(TIMEOUTS.callByAttempt).toEqual({ timeoutMs: 5_000, retry: { kind: 'schedule', delays: [1_000, 2_000, 4_000, 8_000], tail: null, jitter: true, runOnOnline: false } })
    const r = rig()
    let n = 0
    r.fetch.route('GET /calls/by-attempt/*', () => (++n <= 2 ? { status: 404, body: { detail: { error: 'not_found' } } } : { status: 200, body: { id: 'call_out', direction: 'outbound', line_id: null, line_number: null, contact_name: null, status: 'ringing' } }))
    const p = r.api.callDetails({ attemptId: 'a1' }, 'call:x')
    await r.scheduler.advance(500)
    expect(n).toBe(1)
    await r.scheduler.advance(4_000)
    await expect(p).resolves.toMatchObject({ id: 'call_out' })
    expect(n).toBe(3)
    // Never found: 5 attempts (0, 1, 2, 4, 8 s), then null.
    r.fetch.route('GET /calls/by-attempt/*', () => ({ status: 404, body: { detail: { error: 'not_found' } } }))
    const before = r.fetch.count('GET /calls/by-attempt/*')
    const never = r.api.callDetails({ attemptId: 'a2' }, 'call:y')
    await r.scheduler.advance(30_000)
    await expect(never).resolves.toBeNull()
    expect(r.fetch.count('GET /calls/by-attempt/*') - before).toBe(5)
    // A refusal other than not-found (e.g. 401) is not retried.
    r.fetch.route('GET /calls/by-attempt/*', () => ({ status: 401, body: { detail: { error: 'session_ended' } } }))
    const refused = r.api.callDetails({ attemptId: 'a3' }, 'call:z')
    await r.scheduler.advance(30_000)
    await expect(refused).resolves.toBeNull()
  })

  test('callByAttempt (F9): not-found-yet 404s log at debug, giving up logs one warn, never dialer_not_enabled', async () => {
    const entries: { level: LogLevelName; entry: LogEntry }[] = []
    const record = (level: LogLevelName) => (entry: LogEntry) => { entries.push({ level, entry }) }
    const log = createLog({ logger: { error: record('error'), warn: record('warn'), info: record('info'), debug: record('debug') }, level: 'debug' })
    const at = (level: LogLevelName) => entries.filter((e) => e.level === level).map((e) => e.entry)
    const notFound = { status: 404, body: { detail: { error: 'not_found', message: "No call of this dialer's for that attempt yet." } } }
    const found = { status: 200, body: { id: 'call_out', direction: 'outbound', line_id: null, line_number: null, contact_name: null, status: 'ringing' } }
    const r = rig(log)

    // Two not-yet 404s, then the call: two quiet debug lines, no warn.
    let n = 0
    r.fetch.route('GET /calls/by-attempt/*', () => (++n <= 2 ? notFound : found))
    const p = r.api.callDetails({ attemptId: 'a1' }, 'call:x')
    await r.scheduler.advance(5_000)
    await expect(p).resolves.toMatchObject({ id: 'call_out' })
    expect(at('warn')).toEqual([])
    expect(at('debug')).toEqual([
      { event: 'backend.failure', fields: expect.objectContaining({ call: 'callByAttempt', status: 404, code: 'call_not_found', routine: true }) },
      { event: 'backend.failure', fields: expect.objectContaining({ call: 'callByAttempt', status: 404, code: 'call_not_found', routine: true }) },
    ])

    // Never recorded: 5 quiet attempts, then exactly one warn saying it gave up.
    entries.length = 0
    r.fetch.route('GET /calls/by-attempt/*', () => notFound)
    const never = r.api.callDetails({ attemptId: 'a2' }, 'call:y')
    await r.scheduler.advance(30_000)
    await expect(never).resolves.toBeNull()
    expect(at('debug')).toHaveLength(5)
    expect(at('warn')).toEqual([{ event: 'backend.failure', fields: { call: 'callByAttempt', gave_up: true, attempts: 5 } }])
    expect(JSON.stringify(entries)).not.toContain('dialer_not_enabled')

    // A 404 for another reason (no such route, older backend) still warns.
    entries.length = 0
    r.fetch.route('GET /calls/by-attempt/*', () => ({ status: 404, body: { detail: 'Not Found' } }))
    const otherCode = r.api.callDetails({ attemptId: 'a3' }, 'call:z')
    await r.scheduler.advance(30_000)
    await expect(otherCode).resolves.toBeNull()
    expect(at('warn').filter((e) => e.fields['status'] === 404)).toHaveLength(5)
    expect(at('debug')).toEqual([])

    // A 401 on the same route still warns (and isn't retried, so no give-up line).
    entries.length = 0
    r.fetch.route('GET /calls/by-attempt/*', () => ({ status: 401, body: { detail: { error: 'session_ended' } } }))
    await expect(r.api.callDetails({ attemptId: 'a4' }, 'call:w')).resolves.toBeNull()
    expect(at('warn')).toEqual([{ event: 'backend.failure', fields: expect.objectContaining({ call: 'callByAttempt', status: 401, code: 'session_ended' }) }])

    // GET /calls/{id} doesn't mark not_found as routine: its 404 still warns, as call_not_found.
    entries.length = 0
    r.fetch.route('GET /calls/*', () => notFound)
    await expect(r.api.callDetails({ callId: 'c9' }, 'call:v')).resolves.toBeNull()
    expect(at('warn')).toEqual([{ event: 'backend.failure', fields: expect.objectContaining({ call: 'callDetails', status: 404, code: 'call_not_found' }) }])
    expect(at('debug')).toEqual([])
  })

  test('answered: 5 s, once after 3 s on a transient failure', async () => {
    expect(TIMEOUTS.answered).toEqual({ timeoutMs: 5_000, retry: { kind: 'once', afterMs: 3_000 } })
    const r = rig()
    r.fetch.route('POST /calls/*/answered', () => 'network-error')
    r.api.answered('c1', 'call:x')
    await r.scheduler.advance(2_000)
    expect(r.fetch.count('POST /calls/*/answered')).toBe(1)
    await r.scheduler.advance(2_000)
    expect(r.fetch.count('POST /calls/*/answered')).toBe(2)
    await r.scheduler.advance(10_000)
    expect(r.fetch.count('POST /calls/*/answered')).toBe(2)
  })

  test('outcome: attempt 1 now, attempt 2 after 1 s, "unknown" at the 3 s deadline', async () => {
    expect(TIMEOUTS.outcome).toEqual({ timeoutMs: 3_000, retry: { kind: 'deadline', attemptsAtMs: [0, 1_000], deadlineMs: 3_000 } })
    const r = rig()
    r.backend.outcome = 'ringing'
    const p = r.api.outcome('c1', 'call:x')
    await r.scheduler.advance(999)
    expect(r.fetch.count('GET /calls/*/outcome')).toBe(1)
    await r.scheduler.advance(1)
    expect(r.fetch.count('GET /calls/*/outcome')).toBe(2)
    await r.scheduler.advance(2_000)
    await expect(p).resolves.toBe('unknown')
    r.backend.outcome = 'missed'
    await expect(r.api.outcome('c2', 'call:y')).resolves.toBe('missed')
    // answered_here (this session's own claim) is "ask again", then unknown.
    r.backend.outcomeOverride = { outcome: 'answered_here' }
    const own = r.api.outcome('c4', 'call:w')
    await r.scheduler.advance(3_000)
    await expect(own).resolves.toBe('unknown')
    r.backend.outcomeOverride = null
    r.fetch.route('GET /calls/*/outcome', () => 'hang')
    const hung = r.api.outcome('c3', 'call:z')
    await r.scheduler.advance(3_000)
    await expect(hung).resolves.toBe('unknown')
  })

  test('end: 12 s, retries 1 / 2 / 3 / 4 s then 5 s ×9, jittered, keepalive, then gives up', async () => {
    expect(TIMEOUTS.end.timeoutMs).toBe(12_000)
    const r = rig()
    r.fetch.route('POST /calls/end', () => ({ status: 503, body: null }))
    r.api.end({ attempt_id: 'a1' })
    await r.scheduler.advance(0)
    let total = 0
    for (const wait of [1_000, 2_000, 3_000, 4_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000]) {
      total += wait
      await r.scheduler.advance(wait)
    }
    expect(total).toBe(55_000)
    expect(r.fetch.count('POST /calls/end')).toBe(14)
    expect(r.api.pendingEnds()).toHaveLength(0)
    await r.scheduler.advance(60_000)
    expect(r.fetch.count('POST /calls/end')).toBe(14)
    expect(r.registry.count()).toBe(0)
    // A refusal (4xx) is never retried.
    const s = rig()
    s.fetch.route('POST /calls/end', () => ({ status: 403, body: { detail: { error: 'call_owned_elsewhere' } } }))
    s.api.end({ call_id: 'c1' })
    await s.scheduler.advance(30_000)
    expect(s.fetch.count('POST /calls/end')).toBe(1)
  })

  test('end: a timed-out attempt is retried like a network failure', async () => {
    const r = rig()
    let n = 0
    r.fetch.route('POST /calls/end', () => (++n === 1 ? 'hang' : { status: 204 }))
    r.api.end({ call_id: 'c1' })
    await r.scheduler.advance(12_000)
    await r.scheduler.advance(1_300)
    expect(n).toBe(2)
    expect(r.api.pendingEnds()).toHaveLength(0)
  })

  test('release: a beacon (no response read, no retry)', () => {
    expect(TIMEOUTS.release).toEqual({ timeoutMs: null, retry: { kind: 'beacon' } })
    const fp = createFakePlatform()
    const beacons = createBeacons({ beacon: fp.platform.beacon, base: 'https://api.test/embed/dialer', log: silentLog })
    expect(beacons.releaseToken('t_x.y')).toBe(true)
    expect(beacons.endCall('t_x.y', { call_id: 'c1' })).toBe(true)
    expect(fp.beacon.sent.map((b) => b.body)).toEqual([{ credential: 't_x.y' }, { credential: 't_x.y', call_id: 'c1' }])
    const broken = createBeacons({ beacon: { send: () => { throw new Error('x') } }, base: 'b', log: silentLog })
    expect(broken.releaseToken('t')).toBe(false)
  })

  test('token: 10 s; tokenProvider: 15 s; both retry 5 / 15 / 45 s then 60 s, on online at once', () => {
    for (const call of ['token', 'tokenProvider'] as const) {
      expect(TIMEOUTS[call].retry).toEqual({ kind: 'schedule', delays: [5_000, 15_000, 45_000], tail: 60_000, jitter: true, runOnOnline: true })
    }
    expect(TIMEOUTS.token.timeoutMs).toBe(10_000)
    expect(TIMEOUTS.tokenProvider.timeoutMs).toBe(15_000)
  })
})

describe('token manager', () => {
  function tm(overrides: Partial<Parameters<typeof createTokenManager>[0]> = {}) {
    const r = rig()
    const events: TokenEvent[] = []
    const m = createTokenManager({
      provider: r.backend.provider, http: r.http, clock: r.platform.clock, scheduler: r.platform.scheduler, random: () => 0.5,
      storage: r.storage, reuseStoredSession: () => true, registry: r.registry, log: silentLog, hasLiveCall: () => false,
      onEvent: (e) => events.push(e), ...overrides,
    })
    return { r, m, events, types: () => events.map((e) => e.type) }
  }

  test('start: mint, voice token, session + allowance events; credential and voice token readable', async () => {
    const { r, m, types } = tm()
    m.start()
    await r.scheduler.advance(0)
    expect(types()).toEqual(['session', 'allowance', 'allowance', 'voiceToken'])
    expect(m.credential()).toMatch(/^t_tok1/)
    expect(m.voiceToken()).toMatch(/^eyJ/)
    expect(m.sessionId()).toBe('sess_1')
  })

  test('the provider times out after 15 s (retryable)', async () => {
    const { r, m, events } = tm({ provider: () => new Promise(() => {}) })
    m.start()
    await r.scheduler.advance(15_000)
    expect(events[0]).toMatchObject({ type: 'failed', fatal: false, retryInMs: 5_000 })
  })

  test('a provider error with a non-retryable code is fatal; with none it is token_unavailable', async () => {
    const fatal = tm()
    fatal.r.backend.providerFailures.push(Object.assign(new Error('nope'), { code: 'dialer_not_enabled' }))
    fatal.m.start()
    await fatal.r.scheduler.advance(0)
    expect(fatal.events).toEqual([expect.objectContaining({ type: 'failed', fatal: true })])
    const plain = tm()
    plain.r.backend.providerFailures.push('a string')
    plain.m.start()
    await plain.r.scheduler.advance(0)
    expect(plain.events[0]).toMatchObject({ type: 'failed', fatal: false, error: expect.objectContaining({ code: 'token_unavailable' }) })
  })

  test('review 2: a provider answer that is not a dialer token is a RETRYABLE token_unavailable (never fatal)', async () => {
    const { r, m, events } = tm({ provider: () => Promise.resolve({ nope: true } as never) })
    m.start()
    await r.scheduler.advance(0)
    expect(events[0]).toMatchObject({ type: 'failed', fatal: false, retryInMs: 5_000, error: expect.objectContaining({ code: 'token_unavailable' }) })
  })

  test('review 2: a /token answer without a usable token is retryable too', async () => {
    const { r, m, events } = tm()
    r.backend.tokenQueue.push({ status: 200, body: { identity: 'x' } })
    m.start()
    await r.scheduler.advance(0)
    expect(events.find((e) => e.type === 'failed')).toMatchObject({ fatal: false, error: expect.objectContaining({ code: 'token_unavailable' }) })
    await r.scheduler.advance(6_000)
    expect(m.voiceToken()).toMatch(/^eyJ/)
  })

  test('401 token_expired on /token mints a new dialer token and retries (not a session end)', async () => {
    const { r, m, events } = tm()
    m.start()
    await r.scheduler.advance(0)
    r.backend.tokenQueue.push({ status: 401, body: { detail: { error: 'token_expired', message: 'expired' } } })
    m.refresh('rejected')
    await r.scheduler.advance(6_000)
    expect(events.some((e) => e.type === 'failed' && e.fatal)).toBe(false)
    expect(r.backend.mints).toBe(2)
    expect(r.backend.voiceTokens).toBe(2)
  })

  test('the voice token is refreshed from ttl_seconds, not from expires_at (the session\'s end)', async () => {
    const { r, m } = tm()
    m.start()
    await r.scheduler.advance(0)
    await r.scheduler.advance(6.6 * 60_000)
    expect(r.backend.voiceTokens).toBe(2)
  })

  test('review 6: paused (dialer stopped) → no refresh at all until start() again', async () => {
    const { r, m } = tm()
    m.start()
    await r.scheduler.advance(0)
    m.pause()
    m.refresh('rejected')
    await r.scheduler.advance(60 * 60_000)
    expect([r.backend.mints, r.backend.voiceTokens]).toEqual([1, 1])
    m.start()
    await r.scheduler.advance(0)
    expect(r.backend.voiceTokens).toBe(2)
  })

  test('a 429 waits at least a minute (or Retry-After)', async () => {
    const { r, m, events } = tm()
    r.backend.tokenQueue.push({ status: 429, body: { detail: { error: 'rate_limited' } }, headers: { 'Retry-After': '90' } })
    m.start()
    await r.scheduler.advance(0)
    expect(events.find((e) => e.type === 'failed')).toMatchObject({ retryInMs: 90_000 })
  })

  test('wall-clock and online checks refresh only when due; a refusal refreshes now', async () => {
    const { r, m } = tm()
    m.start()
    await r.scheduler.advance(0)
    m.refresh('wall_clock')
    m.refresh('online')
    await r.scheduler.advance(0)
    expect(r.backend.voiceTokens).toBe(1)
    m.refresh('rejected')
    await r.scheduler.advance(0)
    expect(r.backend.voiceTokens).toBe(2)
    r.scheduler.now += 6 * 60_000
    m.refresh('wall_clock')
    await r.scheduler.advance(0)
    expect(r.backend.voiceTokens).toBe(3)
    r.scheduler.now += 6 * 60_000
    m.refresh('online')
    await r.scheduler.advance(0)
    expect(r.backend.voiceTokens).toBe(4)
    m.dispose()
    m.refresh('rejected')
    await r.scheduler.advance(0)
    expect(r.backend.voiceTokens).toBe(4)
  })

  test('reconnect / restart reasons reach the provider; release forces a new mint', async () => {
    const { r, m } = tm()
    m.start()
    await r.scheduler.advance(0)
    m.markReleased()
    m.refresh('restart')
    await r.scheduler.advance(0)
    expect(r.backend.lastProviderRequest?.reason).toBe('restart')
    r.scheduler.now += 8 * 60_000
    m.refresh('reconnect')
    await r.scheduler.advance(0)
    expect(r.backend.lastProviderRequest?.reason).toBe('reconnect')
  })

  test('the stored session id is passed only when reuse is allowed', async () => {
    const allowed = tm()
    allowed.r.storage.set('ibubbl.dialer.session_id', 'sess_old')
    allowed.m.start()
    await allowed.r.scheduler.advance(0)
    expect(allowed.r.backend.lastProviderRequest).toEqual({ sessionId: 'sess_old', reason: 'start' })
    const dup = tm({ reuseStoredSession: () => false })
    dup.r.storage.set('ibubbl.dialer.session_id', 'sess_old')
    dup.m.start()
    await dup.r.scheduler.advance(0)
    expect(dup.r.backend.lastProviderRequest).toEqual({ sessionId: null, reason: 'start' })
  })

  test('the call budget: reserve mints when used up; exhaust forces it', async () => {
    const { r, m } = tm()
    r.backend.maxCalls = 2
    m.start()
    await r.scheduler.advance(0)
    await m.reserveCall()
    await m.reserveCall()
    expect(r.backend.mints).toBe(1)
    await m.reserveCall()
    expect(r.backend.mints).toBe(2)
    m.exhaustCallBudget()
    await m.reserveCall()
    expect(r.backend.mints).toBe(3)
  })

  test('session mismatch while a call is live: hold the new session until callEnded()', async () => {
    let live = true
    const { r, m, events } = tm({ hasLiveCall: () => live })
    m.start()
    await r.scheduler.advance(0)
    r.backend.sessionId = 'sess_2'
    m.exhaustCallBudget()
    await m.reserveCall()
    expect(events.some((e) => e.type === 'sessionMismatch')).toBe(true)
    expect(m.sessionId()).toBe('sess_1')
    live = false
    m.callEnded()
    expect(m.sessionId()).toBe('sess_2')
    m.callEnded()
    expect(m.sessionId()).toBe('sess_2')
  })
})

describe('backend.failure log levels by route (call_not_found, F9 / F10)', () => {
  const notFound = { status: 404, body: { detail: { error: 'not_found', message: 'Not found.' } } }
  const bare404 = { status: 404, body: { detail: 'Not Found' } }
  function logged() {
    const entries: { level: LogLevelName; entry: LogEntry }[] = []
    const record = (level: LogLevelName) => (entry: LogEntry) => { entries.push({ level, entry }) }
    const log = createLog({ logger: { error: record('error'), warn: record('warn'), info: record('info'), debug: record('debug') }, level: 'debug' })
    const at = (level: LogLevelName) => entries.filter((e) => e.level === level).map((e) => e.entry)
    return { entries, log, at }
  }

  test('/answered 404 not_found warns, as call_not_found (a call that just rang should be visible)', async () => {
    const l = logged()
    const r = rig(l.log)
    r.fetch.route('POST /calls/*/answered', () => notFound)
    r.api.answered('c1', 'call:x')
    await r.scheduler.advance(10_000)
    expect(l.at('warn')).toEqual([{ event: 'backend.failure', fields: expect.objectContaining({ call: 'answered', status: 404, code: 'call_not_found' }) }])
    expect(r.fetch.count('POST /calls/*/answered')).toBe(1)
  })

  test('/outcome 404 not_found is routine (info, no warn); a bare 404 still warns', async () => {
    const l = logged()
    const r = rig(l.log)
    r.fetch.route('GET /calls/*/outcome', () => notFound)
    const p = r.api.outcome('c1', 'call:x')
    await r.scheduler.advance(5_000)
    await expect(p).resolves.toBe('unknown')
    expect(l.at('warn')).toEqual([])
    expect(l.at('info').length).toBeGreaterThan(0)
    for (const e of l.at('info')) expect(e).toEqual({ event: 'backend.failure', fields: expect.objectContaining({ call: 'outcome', status: 404, code: 'call_not_found', routine: true }) })

    l.entries.length = 0
    r.fetch.route('GET /calls/*/outcome', () => bare404)
    const q = r.api.outcome('c2', 'call:y')
    await r.scheduler.advance(5_000)
    await expect(q).resolves.toBe('unknown')
    expect(l.at('warn').length).toBeGreaterThan(0)
    for (const e of l.at('warn')) expect(e.fields).toMatchObject({ call: 'outcome', status: 404, code: 'dialer_not_enabled' })
    expect(l.at('info')).toEqual([])
  })

  test('/calls/end 404 not_found is routine (info, no warn, no retry); a bare 404 still warns', async () => {
    const l = logged()
    const r = rig(l.log)
    r.fetch.route('POST /calls/end', () => notFound)
    r.api.end({ call_id: 'c1' })
    await r.scheduler.advance(60_000)
    expect(r.fetch.count('POST /calls/end')).toBe(1)
    expect(l.at('warn')).toEqual([])
    expect(l.at('info')).toEqual([{ event: 'backend.failure', fields: expect.objectContaining({ call: 'end', status: 404, code: 'call_not_found', routine: true }) }])

    l.entries.length = 0
    r.fetch.route('POST /calls/end', () => bare404)
    r.api.end({ call_id: 'c2' })
    await r.scheduler.advance(60_000)
    expect(l.at('warn')).toEqual([{ event: 'backend.failure', fields: expect.objectContaining({ call: 'end', status: 404, code: 'dialer_not_enabled' }) }])
    expect(l.at('info')).toEqual([])
  })

  test('endLive rejects with call_not_found (info); /token 404 not_found still warns dialer_not_enabled', async () => {
    const l = logged()
    const r = rig(l.log)
    r.fetch.route('POST /calls/end', () => notFound)
    await expect(r.api.endLive('c1')).rejects.toMatchObject({ code: 'call_not_found', status: 404 })
    expect(l.at('warn')).toEqual([])
    expect(l.at('info')).toHaveLength(1)

    l.entries.length = 0
    r.fetch.route('POST /token', () => notFound)
    await expect(r.http.request('token', '/token', { method: 'POST', body: {}, credential: 't_cred.secret', kind: 'token' })).rejects.toMatchObject({ code: 'dialer_not_enabled' })
    expect(l.at('warn')).toEqual([{ event: 'backend.failure', fields: expect.objectContaining({ call: 'token', status: 404, code: 'dialer_not_enabled' }) }])
  })

  test('/lines/for (F10): 422 invalid_phone while typing logs at debug, never warn; another 422 still warns', async () => {
    const l = logged()
    const r = rig(l.log)
    r.fetch.route('POST /lines/for', () => ({ status: 422, body: { detail: { error: 'invalid_phone', message: 'Enter a valid phone number.' } } }))
    await expect(r.api.linesFor('+1347')).rejects.toMatchObject({ code: 'invalid_number', status: 422 })
    expect(l.at('warn')).toEqual([])
    expect(l.at('debug')).toEqual([{ event: 'backend.failure', fields: expect.objectContaining({ call: 'linesFor', status: 422, code: 'invalid_number', routine: true }) }])

    l.entries.length = 0
    r.fetch.route('POST /lines/for', () => ({ status: 422, body: { detail: { error: 'international_calling_disabled' } } }))
    await expect(r.api.linesFor('+447700900123')).rejects.toMatchObject({ code: 'number_not_allowed' })
    expect(l.at('warn')).toEqual([{ event: 'backend.failure', fields: expect.objectContaining({ call: 'linesFor', status: 422, code: 'number_not_allowed' }) }])
    expect(l.at('debug')).toEqual([])
  })

  test('no call route ever logs dialer_not_enabled for iBubbl\'s not_found', async () => {
    const l = logged()
    const r = rig(l.log)
    for (const key of ['GET /calls/by-attempt/*', 'GET /calls/*/outcome', 'POST /calls/*/answered', 'POST /calls/end', 'GET /calls/*']) r.fetch.route(key, () => notFound)
    void r.api.callDetails({ attemptId: 'a1' }, 'call:a')
    void r.api.callDetails({ callId: 'c1' }, 'call:b')
    r.api.answered('c1', 'call:c')
    void r.api.outcome('c1', 'call:d')
    r.api.end({ call_id: 'c1' })
    await r.api.endLive('c1').catch(() => {})
    await r.scheduler.advance(60_000)
    expect(l.entries.length).toBeGreaterThan(0)
    expect(JSON.stringify(l.entries)).not.toContain('dialer_not_enabled')
  })
})
