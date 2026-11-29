import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import type { FetchFunction } from '@ibubbl/dialer-server'
import { createApp } from './app.js'
import { readConfig } from './config.js'
import type { Config } from './config.js'

const API_KEY = 'ib_pk_example_not_a_real_key_0123456789'
const ORIGIN = 'http://localhost:5173'

const config: Config = readConfig({
  IBUBBL_API_KEY: API_KEY,
  IBUBBL_LINE_IDS: 'line-a, line-b',
  IBUBBL_DEFAULT_LINE_ID: 'line-b',
  ALLOWED_ORIGINS: `${ORIGIN},http://localhost:5174`,
  EXAMPLE_USER_ID: 'user-42',
})

const minted = (sessionId: string) => ({
  token: 't_example.secret',
  session_id: sessionId,
  expires_at: '2026-11-28T12:15:00Z',
  session_expires_at: '2026-11-28T20:00:00Z',
  lines: [{ id: 'line-a', number: '+13475550100' }, { id: 'line-b', number: '+13475550101' }],
  default_line_id: 'line-b',
  inbound: true,
  max_calls_per_token: 10,
  allowance: null,
})

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> }

/** A fake iBubbl API: records each request, answers with `answer(n)`. */
function fakeApi(answer: (n: number, body: Record<string, unknown>) => { status: number; body: unknown; headers?: Record<string, string> }) {
  const sent: Sent[] = []
  const fetch: FetchFunction = async (url, init) => {
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
    sent.push({ url, headers: init.headers, body })
    const a = answer(sent.length, body)
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'Content-Type': 'application/json', ...a.headers } })
  }
  return { fetch, sent }
}

let server: Server | null = null
const logged: string[] = []

async function start(fetch: FetchFunction): Promise<string> {
  server = createApp(config, { fetch, logError: (m) => logged.push(m) }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function post(base: string, body: unknown, origin: string | null = ORIGIN) {
  const res = await fetch(`${base}/api/ibubbl-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, text, headers: res.headers, json: JSON.parse(text) as Record<string, unknown> }
}

const headerText = (h: Headers) => [...h.entries()].map(([k, v]) => `${k}: ${v}`).join('\n')

afterEach(async () => {
  if (server) {
    server.close()
    await once(server, 'close')
    server = null
  }
  logged.length = 0
})

describe('node-token-server example', () => {
  it('mints with the API key in the header only and returns the token unchanged', async () => {
    const api = fakeApi((_n, body) => ({ status: 201, body: minted((body['session_id'] as string | undefined) ?? 'ds_new') }))
    const base = await start(api.fetch)
    const res = await post(base, { sessionId: null })

    expect(res.status).toBe(200)
    expect(res.json).toEqual(minted('ds_new'))
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(api.sent).toHaveLength(1)
    expect(api.sent[0]!.url).toBe('https://api.ibubbl.com/v1/dialer/tokens')
    expect(api.sent[0]!.headers['Authorization']).toBe(`Bearer ${API_KEY}`)
    expect(api.sent[0]!.body).toEqual({
      line_ids: ['line-a', 'line-b'],
      default_line_id: 'line-b',
      external_user_id: 'user-42',
      allowed_origins: [ORIGIN, 'http://localhost:5174'],
      inbound: true,
    })
    expect(res.text).not.toContain(API_KEY)
    expect(headerText(res.headers)).not.toContain(API_KEY)
  })

  it('passes the page\'s sessionId through as session_id', async () => {
    const api = fakeApi((_n, body) => ({ status: 201, body: minted(body['session_id'] as string) }))
    const base = await start(api.fetch)
    const res = await post(base, { sessionId: 'ds_existing-1' })

    expect(res.status).toBe(200)
    expect(api.sent[0]!.body['session_id']).toBe('ds_existing-1')
    expect(res.json['session_id']).toBe('ds_existing-1')
  })

  it.each(['session_mismatch', 'session_ended'])('starts a new session once when the old one cannot be reused (409 %s)', async (code) => {
    const api = fakeApi((n) => n === 1
      ? { status: 409, body: { detail: { error: code, message: 'That session cannot be reused.' } } }
      : { status: 201, body: minted('ds_fresh') })
    const base = await start(api.fetch)
    const res = await post(base, { sessionId: 'ds_old' })

    expect(res.status).toBe(200)
    expect(res.json['session_id']).toBe('ds_fresh')
    expect(api.sent.map((s) => s.body['session_id'])).toEqual(['ds_old', undefined])
  })

  it('does not loop: a fresh mint that is refused is answered as is', async () => {
    const api = fakeApi(() => ({ status: 409, body: { detail: { error: 'session_mismatch', message: 'No.' } } }))
    const base = await start(api.fetch)
    const res = await post(base, { sessionId: 'ds_old' })

    expect(res.status).toBe(409)
    expect(api.sent).toHaveLength(2)
  })

  it('forwards iBubbl\'s code, status and Retry-After, never the key', async () => {
    const api = fakeApi(() => ({ status: 429, body: { detail: { error: 'rate_limited', message: 'Too many token requests.' } }, headers: { 'Retry-After': '7' } }))
    const base = await start(api.fetch)
    const res = await post(base, {})

    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('7')
    expect(res.json).toEqual({ error: { code: 'rate_limited', message: 'Too many token requests.', retryable: true, retry_after_seconds: 7 } })
    expect(res.text + headerText(res.headers) + logged.join('\n')).not.toContain(API_KEY)
  })

  it('answers 502 connection_failed when iBubbl cannot be reached', async () => {
    const base = await start(async () => { throw new TypeError('fetch failed') })
    const res = await post(base, {})

    expect(res.status).toBe(502)
    expect((res.json['error'] as Record<string, unknown>)['code']).toBe('connection_failed')
    expect(res.text + logged.join('\n')).not.toContain(API_KEY)
  })

  it('refuses other origins, bad session ids and malformed JSON without calling iBubbl', async () => {
    const api = fakeApi(() => ({ status: 201, body: minted('ds_x') }))
    const base = await start(api.fetch)

    expect((await post(base, {}, 'https://evil.example')).status).toBe(403)
    expect((await post(base, { sessionId: 42 })).status).toBe(400)
    expect((await post(base, { sessionId: '../../etc' })).status).toBe(400)
    const bad = await post(base, '{not json')
    expect(bad.status).toBe(400)
    expect(bad.text).not.toContain('SyntaxError')
    expect(api.sent).toHaveLength(0)
  })
})

describe('readConfig', () => {
  const ok = { IBUBBL_API_KEY: API_KEY, IBUBBL_LINE_IDS: 'line-a' }

  it('needs the API key and at least one line', () => {
    expect(() => readConfig({ IBUBBL_LINE_IDS: 'line-a' })).toThrow(/IBUBBL_API_KEY/)
    expect(() => readConfig({ IBUBBL_API_KEY: API_KEY })).toThrow(/IBUBBL_LINE_IDS/)
  })

  it('checks the default line, the origins and the user id', () => {
    expect(() => readConfig({ ...ok, IBUBBL_DEFAULT_LINE_ID: 'line-z' })).toThrow(/IBUBBL_DEFAULT_LINE_ID/)
    expect(() => readConfig({ ...ok, ALLOWED_ORIGINS: 'http://localhost:5173/' })).toThrow(/trailing slash/)
    expect(() => readConfig({ ...ok, ALLOWED_ORIGINS: 'nope' })).toThrow(/not an origin/)
    expect(() => readConfig({ ...ok, EXAMPLE_USER_ID: 'rep@example.com' })).toThrow(/opaque/)
    expect(readConfig(ok)).toMatchObject({ defaultLineId: null, inbound: true, port: 8787, userId: 'example-user-1' })
  })
})
