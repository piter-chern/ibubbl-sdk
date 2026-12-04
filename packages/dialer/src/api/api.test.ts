import { describe, expect, test } from 'vitest'
import { createHarness, startReady } from '../../test/fakes/harness.js'
import { Dialer } from '../index.js'
import { AudioBlockedError, CallLimitReachedError, CallOwnedElsewhereError, DialerError, RateLimitedError, toDialerError } from './errors.js'
import { TypedEmitter } from './events.js'
import { resolveOptions } from './options.js'

describe('errors', () => {
  test('engine data becomes the right public class', () => {
    const data = (code: string, extra: Record<string, unknown> = {}) => ({ isEngineError: true, code, retryable: true, message: 'm', status: 429, retryAfterMs: 12_000, detail: null, requestId: 'r1', ...extra })
    const limit = toDialerError(data('call_limit_reached', { detail: { limit: 'customer.calls_today', exceeded: 1, retry_at: '2026-11-29T05:00:00Z', allowance: null } }))
    expect(limit).toBeInstanceOf(CallLimitReachedError)
    expect(limit).toMatchObject({ code: 'call_limit_reached', retryable: true, limit: 'customer.calls_today', exceeded: 1, retryAt: '2026-11-29T05:00:00Z', retryInS: 12, requestId: 'r1', status: 429 })
    expect(toDialerError(data('call_limit_reached', { detail: { retry_in_s: 4 }, retryAfterMs: null }))).toMatchObject({ retryInS: 4, limit: null })
    expect(toDialerError(data('call_limit_reached', { retryAfterMs: null }))).toMatchObject({ retryInS: null })
    expect(toDialerError(data('rate_limited'))).toBeInstanceOf(RateLimitedError)
    expect(toDialerError(data('rate_limited'))).toMatchObject({ retryAfterSeconds: 12 })
    expect(toDialerError(data('rate_limited', { retryAfterMs: null }))).toMatchObject({ retryAfterSeconds: null })
    expect(toDialerError(data('call_owned_elsewhere'))).toBeInstanceOf(CallOwnedElsewhereError)
    expect(toDialerError(data('audio_blocked'))).toBeInstanceOf(AudioBlockedError)
    expect(toDialerError(data('line_unusable'))).toMatchObject({ code: 'line_unusable', retryable: false })
    expect(toDialerError(new Error('plain'))).toMatchObject({ code: 'unknown_error', message: 'plain' })
    expect(toDialerError('weird')).toMatchObject({ code: 'unknown_error' })
    const same = new DialerError('invalid_state', 'x')
    expect(toDialerError(same)).toBe(same)
    expect(new AudioBlockedError().message).toMatch(/enableAudio/)
    expect(toDialerError({ isEngineError: true, code: 'line_unusable' })).toMatchObject({ message: 'line_unusable' })
  })
})

describe('options', () => {
  const provider = () => Promise.reject(new Error('x'))
  test('defaults', () => {
    expect(resolveOptions({ tokenProvider: provider }, 'https://api.ibubbl.com')).toMatchObject({
      playIncomingRingtone: true, debugLog: false, logLevel: 'warn', storage: 'session', protectRinging: true, closeProtection: true, apiBaseUrl: 'https://api.ibubbl.com',
    })
  })
  test.each([
    [undefined],
    [{}],
    [{ tokenProvider: provider, logLevel: 'loud' }],
    [{ tokenProvider: provider, storage: 'local' }],
    [{ tokenProvider: provider, logger: { warn() {} } }],
    [{ tokenProvider: provider, apiBaseUrl: 'ftp://x' }],
    [{ tokenProvider: provider, protectRinging: 'yes' }],
  ])('refuses %j', (o) => {
    expect(() => resolveOptions(o as never, 'https://api.ibubbl.com')).toThrow(DialerError)
  })
})

describe('emitter', () => {
  test('on / once / off / clear; a throwing listener does not stop the others', () => {
    const e = new TypedEmitter<{ a: [n: number] }>()
    const seen: number[] = []
    e.on('a', () => { throw new Error('x') })
    const off = e.on('a', (n) => seen.push(n))
    e.once('a', (n) => seen.push(n * 10))
    e.emit('a', 1)
    e.emit('a', 2)
    off()
    e.emit('a', 3)
    expect(seen).toEqual([1, 10, 2])
    expect(e.listenerCount()).toBe(1)
    e.clear()
    expect(e.listenerCount()).toBe(0)
  })
})

describe('Dialer input validation and getters', () => {
  test('bad numbers, line ids, keys, digits and mute values are refused before anything is sent', async () => {
    const h = createHarness()
    await startReady(h)
    await expect(h.dialer.call('not a number')).rejects.toMatchObject({ code: 'invalid_number' })
    await expect(h.dialer.call('+13475550100', { lineId: '' })).rejects.toMatchObject({ code: 'line_not_allowed' })
    await expect(h.dialer.call('+13475550100', { idempotencyKey: '' })).rejects.toMatchObject({ code: 'invalid_state' })
    await expect(h.dialer.conversationLineFor('nope')).rejects.toMatchObject({ code: 'invalid_number' })
    await expect(h.dialer.endLiveCall('')).rejects.toMatchObject({ code: 'invalid_state' })
    expect(h.fetch.count('POST /calls/prepare')).toBe(0)
    const call = await h.dialer.call('+13475550100', { lineId: 'line_2', idempotencyKey: 'key-1' })
    expect(h.fetch.requests.find((r) => r.path === '/calls/prepare')?.body).toEqual({ to: '+13475550100', idempotency_key: 'key-1', line_id: 'line_2' })
    expect(() => call.sendDigits('abc')).toThrow(DialerError)
    expect(() => call.mute('yes' as never)).toThrow(DialerError)
    expect(() => call.mute(true)).toThrow(expect.objectContaining({ code: 'invalid_state' }))
    expect(() => call.accept()).toThrow(expect.objectContaining({ code: 'invalid_state' }))
    h.transport.lastCall().emit({ type: 'accepted' })
    // a bad digit string is the app's mistake, not iBubbl's refusal: invalid_state, and nothing is sent
    for (const bad of ['abc', '', '1'.repeat(33), 12 as never] as string[]) {
      expect(() => call.sendDigits(bad), JSON.stringify(bad)).toThrow(expect.objectContaining({ code: 'invalid_state' }))
    }
    expect(h.transport.lastCall().commands.filter((c) => c.startsWith('digits:'))).toEqual([])
    call.sendDigits('1#')
    call.sendDigits('9'.repeat(32))
    expect(h.transport.lastCall().commands).toContain('digits:1#')
    expect(h.transport.lastCall().commands).toContain(`digits:${'9'.repeat(32)}`)
    expect([call.direction, call.lineId, call.contactName, call.muted, call.ownedHere, call.warnings, call.closeReason]).toEqual(['outbound', 'line_2', 'Dana Contact', false, true, [], null])
    expect(call.getSnapshot()).toBe(call.getSnapshot())
    call.hangup()
    call.hangup()
    expect(() => call.accept()).toThrow(expect.objectContaining({ code: 'invalid_state' }))
    expect(h.dialer.lines.map((l) => l.id)).toEqual(['line_1', 'line_2'])
    expect(h.dialer.sessionId).toBe('sess_1')
    expect(h.dialer.allowance?.mode).toBe('enforce')
    expect(h.dialer.incomingCalls).toEqual([])
    await expect(h.dialer.conversationLineFor('+13475550100')).resolves.toMatchObject({
      line: { number: '+19175550122' }, usable: true, reason: null, candidate: null,
      conversationLine: { number: '+19175550122', allowed: true, usable: true }, defaultLine: { number: '+19175550111' },
    })
    await expect(h.dialer.devices()).resolves.toMatchObject({ outputSelectionSupported: true })
    await h.dialer.destroy()
    await h.dialer.destroy()
    expect(h.dialer.status).toBe('destroyed')
    await expect(h.dialer.start()).rejects.toMatchObject({ code: 'invalid_state' })
  })

  test('getSnapshot is referentially stable until a real change; subscribe fires on change', async () => {
    const h = createHarness()
    let notified = 0
    const off = h.dialer.subscribe(() => { notified += 1 })
    const a = h.dialer.getSnapshot()
    expect(h.dialer.getSnapshot()).toBe(a)
    await startReady(h)
    const b = h.dialer.getSnapshot()
    expect(b).not.toBe(a)
    expect(h.dialer.getSnapshot()).toBe(b)
    expect(notified).toBeGreaterThan(0)
    const before = notified
    h.transport.emit({ type: 'registering' })
    expect(h.dialer.getSnapshot()).toBe(b)
    expect(notified).toBe(before)
    off()
    await h.dialer.destroy()
  })

  test('mic denied at start → microphone_unavailable, stopped; liveCalls and endLiveCall', async () => {
    const h = createHarness()
    h.media.deny = 'NotAllowedError'
    const p = h.dialer.start()
    await h.scheduler.advance(0)
    await expect(p).rejects.toMatchObject({ code: 'microphone_unavailable', detail: { detail: 'denied' } })
    expect(h.dialer.status).toBe('stopped')
    const g = createHarness()
    g.backend.live = [{ id: 'call_x', direction: 'inbound', line_number: '+1', owned_here: false }]
    const lists: unknown[] = []
    g.dialer.on('liveCalls', (c) => lists.push(c))
    await startReady(g)
    await g.scheduler.advance(0)
    expect(g.dialer.liveCalls).toEqual([{ id: 'call_x', direction: 'inbound', lineNumber: '+1', ownedHere: false }])
    g.fetch.route('POST /calls/end', () => ({ status: 403, body: { detail: { error: 'call_owned_elsewhere', message: 'on a call elsewhere' } } }))
    await expect(g.dialer.endLiveCall('call_x')).rejects.toBeInstanceOf(CallOwnedElsewhereError)
    // A call that is already over: call_not_found, not dialer_not_enabled.
    g.fetch.route('POST /calls/end', () => ({ status: 404, body: { detail: { error: 'not_found', message: "No call of this dialer's to end with that id." } } }))
    await expect(g.dialer.endLiveCall('call_x')).rejects.toMatchObject({ code: 'call_not_found', retryable: false, status: 404 })
    // A half-typed number refused by iBubbl: conversationLineFor still rejects with invalid_number (F10).
    g.fetch.route('POST /lines/for', () => ({ status: 422, body: { detail: { error: 'invalid_phone', message: 'Enter a valid phone number.' } } }))
    await expect(g.dialer.conversationLineFor('+13475550')).rejects.toMatchObject({ code: 'invalid_number', status: 422 })
    await g.dialer.destroy()
  })

  test('a prepare refused for limits rejects with CallLimitReachedError and emits limitReached', async () => {
    const h = createHarness()
    await startReady(h)
    const reached: unknown[] = []
    h.dialer.on('limitReached', (i) => reached.push(i))
    h.backend.prepareQueue.push({ status: 429, body: { detail: { error: 'call_limit_reached', limit: 'line.at_once', retry_in_s: 9 } } })
    await expect(h.dialer.call('+13475550100')).rejects.toBeInstanceOf(CallLimitReachedError)
    expect(reached).toHaveLength(1)
    await h.dialer.destroy()
  })

  test('PR-2 suppression_unavailable: call() rejects with a retryable DialerError, nothing is retried by itself, and a retry with the same key goes through', async () => {
    const h = createHarness()
    await startReady(h)
    h.backend.prepareQueue.push({ status: 503, body: { detail: { error: 'suppression_unavailable', message: "This call can't be placed right now. Try again later." } } })
    const err = await h.dialer.call('+13475550100', { idempotencyKey: 'key-7' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DialerError)
    expect(err).toMatchObject({ code: 'suppression_unavailable', retryable: true, status: 503 })
    await h.scheduler.advance(60_000)
    expect(h.fetch.count('POST /calls/prepare')).toBe(1)
    expect(h.dialer.activeCall).toBeNull()
    const call = await h.dialer.call('+13475550100', { idempotencyKey: 'key-7' })
    const bodies = h.fetch.requests.filter((r) => r.path === '/calls/prepare').map((r) => (r.body as { idempotency_key: string }).idempotency_key)
    expect(bodies).toEqual(['key-7', 'key-7'])
    expect(call.state).toBe('connecting')
    await h.dialer.destroy()
  })

  test('new Dialer() needs a tokenProvider', () => {
    expect(() => new Dialer({} as never)).toThrow(DialerError)
  })
})
