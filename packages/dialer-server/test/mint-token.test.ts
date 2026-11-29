// mintToken(): POST /v1/dialer/tokens with the API key, against the
// backend's real response and error shapes (fixture from bfa8fea).

import { isMintTokenResponse } from '@ibubbl/dialer-protocol'
import type { MintTokenRequest } from '@ibubbl/dialer-protocol'
import { describe, expect, test } from 'vitest'
import { DEFAULT_API_BASE_URL, EventFeedClient, IbubblApiError, mintToken } from '../src/index.js'
import { API_KEY, errorReply, FakeApi, fixture } from './fake-api.js'

const request = fixture.mint_request as MintTokenRequest

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (err) {
    return err
  }
  throw new Error('expected a rejection')
}

describe('mintToken()', () => {
  test('the fixture is a valid mint response (the browser SDK accepts it)', () => {
    expect(isMintTokenResponse(fixture.mint_response)).toBe(true)
  })

  test('POSTs the request to /v1/dialer/tokens with the API key and returns the answer unchanged', async () => {
    const api = new FakeApi().reply({ status: 201, body: fixture.mint_response, headers: { 'X-Request-Id': 'req_1' } })
    const token = await mintToken(request, { apiKey: API_KEY, fetch: api.fetch })
    expect(token).toEqual(fixture.mint_response)
    expect(api.requests).toHaveLength(1)
    const [r] = api.requests
    expect(r?.method).toBe('POST')
    expect(r?.url.href).toBe(`${DEFAULT_API_BASE_URL}/v1/dialer/tokens`)
    expect(r?.headers['Authorization']).toBe(`Bearer ${API_KEY}`)
    expect(r?.headers['Content-Type']).toBe('application/json')
    expect(r?.body).toEqual(request)
    // The key travels only in the header.
    expect(r?.url.href).not.toContain(API_KEY)
  })

  test('apiBaseUrl (a trailing slash is fine)', async () => {
    const api = new FakeApi().reply({ status: 201, body: fixture.mint_response })
    await mintToken(request, { apiKey: API_KEY, apiBaseUrl: 'http://localhost:8000/', fetch: api.fetch })
    expect(api.requests[0]?.url.href).toBe('http://localhost:8000/v1/dialer/tokens')
  })

  test.each(Object.entries(fixture.mint_errors))('%s → IbubblApiError with the backend\'s code, and no retry', async (code, e) => {
    const api = new FakeApi().reply(errorReply(e))
    const err = await rejection(mintToken(request, { apiKey: API_KEY, fetch: api.fetch }))
    expect(err).toBeInstanceOf(IbubblApiError)
    const ae = err as IbubblApiError
    expect(ae.name).toBe('IbubblApiError')
    expect(ae.code).toBe(code)
    expect(ae.status).toBe(e.status)
    expect(ae.message).toBe((e.body as { detail: { message: string } }).detail.message)
    expect(ae.retryable).toBe(e.status === 429 || e.status >= 500)
    const headers = (e as { headers?: Record<string, string> }).headers
    expect(ae.retryAfterSeconds).toBe(headers?.['Retry-After'] ? Number(headers['Retry-After']) : null)
    expect(ae.requestId).toBe(headers?.['X-Request-Id'] ?? null)
    expect(api.requests).toHaveLength(1)
    // Never the API key in an error.
    expect(`${ae.message} ${ae.stack ?? ''} ${JSON.stringify(ae)}`).not.toContain(API_KEY)
  })

  test('a network failure is a retryable connection_failed (status 0)', async () => {
    const api = new FakeApi().reply('network-error')
    const err = await rejection(mintToken(request, { apiKey: API_KEY, fetch: api.fetch })) as IbubblApiError
    expect(err).toBeInstanceOf(IbubblApiError)
    expect([err.status, err.code, err.retryable]).toEqual([0, 'connection_failed', true])
    expect(err.message).not.toContain(API_KEY)
  })

  test('no answer within timeoutMs → connection_failed', async () => {
    const api = new FakeApi().reply('hang')
    const err = await rejection(mintToken(request, { apiKey: API_KEY, fetch: api.fetch, timeoutMs: 20 })) as IbubblApiError
    expect([err.status, err.code]).toEqual([0, 'connection_failed'])
    expect(err.message).toMatch(/did not answer/)
  })

  test('the caller\'s own abort rejects with its reason, not an API error', async () => {
    const api = new FakeApi().reply('hang')
    const ac = new AbortController()
    const p = mintToken(request, { apiKey: API_KEY, fetch: api.fetch, signal: ac.signal })
    const reason = new Error('client went away')
    ac.abort(reason)
    expect(await rejection(p)).toBe(reason)
  })

  test('an answer that is not the envelope: unknown_error (a 503 text page stays retryable)', async () => {
    const bad201 = await rejection(mintToken(request, { apiKey: API_KEY, fetch: new FakeApi().reply({ status: 201, body: { token: 'x' } }).fetch })) as IbubblApiError
    expect([bad201.code, bad201.retryable]).toEqual(['unknown_error', false])
    const text201 = await rejection(mintToken(request, { apiKey: API_KEY, fetch: new FakeApi().reply({ status: 201, text: 'ok' }).fetch })) as IbubblApiError
    expect(text201.code).toBe('unknown_error')
    const proxy = await rejection(mintToken(request, { apiKey: API_KEY, fetch: new FakeApi().reply(errorReply(fixture.feed_errors.unavailable)).fetch })) as IbubblApiError
    expect([proxy.status, proxy.code, proxy.retryable, proxy.retryAfterSeconds]).toEqual([503, 'unknown_error', true, 3])
    const fastapi = await rejection(mintToken(request, { apiKey: API_KEY, fetch: new FakeApi().reply({ status: 422, body: { detail: [{ loc: ['body'], msg: 'x' }] } }).fetch })) as IbubblApiError
    expect([fastapi.code, fastapi.message]).toEqual(['unknown_error', 'The iBubbl API answered 422.'])
  })

  test('Retry-After as an HTTP date', async () => {
    const at = new Date(Date.now() + 30_000).toUTCString()
    const api = new FakeApi().reply({ status: 429, body: fixture.mint_errors.rate_limited.body, headers: { 'Retry-After': at } })
    const err = await rejection(mintToken(request, { apiKey: API_KEY, fetch: api.fetch })) as IbubblApiError
    expect(err.retryAfterSeconds).toBeGreaterThanOrEqual(28)
    expect(err.retryAfterSeconds).toBeLessThanOrEqual(31)
  })

  test('bad options and requests are refused before any request', async () => {
    const api = new FakeApi()
    const opts = { apiKey: API_KEY, fetch: api.fetch }
    await expect(mintToken(request, { ...opts, apiKey: '' })).rejects.toThrow(/API key/)
    await expect(mintToken(request, { ...opts, apiKey: `Bearer ${API_KEY}` })).rejects.toThrow(/without "Bearer "/)
    await expect(mintToken(request, { ...opts, apiBaseUrl: 'not a url' })).rejects.toThrow(/apiBaseUrl/)
    await expect(mintToken(request, { ...opts, apiBaseUrl: 'ftp://x' })).rejects.toThrow(/https/)
    await expect(mintToken(null as unknown as MintTokenRequest, opts)).rejects.toThrow(/first argument/)
    await expect(mintToken({ ...request, line_ids: [] }, opts)).rejects.toThrow(/line_ids/)
    await expect(mintToken({ ...request, external_user_id: '' }, opts)).rejects.toThrow(/external_user_id/)
    await expect(mintToken({ ...request, allowed_origins: [] }, opts)).rejects.toThrow(/allowed_origins/)
    expect(api.requests).toHaveLength(0)
  })

  test('apiBaseUrl: https anywhere; plain http only to localhost, 127.0.0.1 or [::1] (the key never goes out in cleartext)', async () => {
    for (const base of ['http://localhost:8000', 'http://127.0.0.1:8000/', 'http://[::1]:8000', 'http://LOCALHOST', 'https://api.ibubbl.com', 'https://staging.example.com:8443']) {
      const api = new FakeApi().reply({ status: 201, body: fixture.mint_response })
      await mintToken(request, { apiKey: API_KEY, apiBaseUrl: base, fetch: api.fetch })
      expect(api.requests, base).toHaveLength(1)
    }
    for (const base of ['http://api.ibubbl.com', 'http://192.168.1.10:8000', 'http://10.0.0.1', 'http://localhost.example.com', 'http://127.0.0.1.nip.io', 'http://[::2]', 'ws://localhost']) {
      const api = new FakeApi()
      await expect(mintToken(request, { apiKey: API_KEY, apiBaseUrl: base, fetch: api.fetch }), base).rejects.toThrow(/https:\/\/.*cleartext/)
      expect(() => new EventFeedClient({ apiKey: API_KEY, apiBaseUrl: base, fetch: api.fetch }), base).toThrow(/cleartext/)
      expect(api.requests).toHaveLength(0)
    }
    await expect(mintToken(request, { apiKey: API_KEY, apiBaseUrl: 'https://user:pw@api.ibubbl.com', fetch: new FakeApi().fetch })).rejects.toThrow(/credentials/)
  })

  test('uses the global fetch by default', async () => {
    const api = new FakeApi().reply({ status: 201, body: fixture.mint_response })
    const original = globalThis.fetch
    globalThis.fetch = api.fetch as unknown as typeof fetch
    try {
      await mintToken(request, { apiKey: API_KEY })
      expect(api.requests).toHaveLength(1)
    } finally {
      globalThis.fetch = original
    }
  })
})
