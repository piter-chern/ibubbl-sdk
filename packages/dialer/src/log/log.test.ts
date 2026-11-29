import { describe, expect, test } from 'vitest'
import { createLog } from './logger.js'
import type { LogEntry } from './logger.js'
import { redactFields } from './redact.js'

describe('redactFields', () => {
  test('secret and personal keys are replaced whatever they hold; phone keys keep 4 digits; strings are scrubbed', () => {
    const circular: Record<string, unknown> = { a: 1 }
    circular['self'] = circular
    const out = redactFields({
      token: 't_abc.def', credential: 'x', authorization: 'Dialer t_a.b', contact_name: 'Dana Contact', contactName: 'Dana', name: 'Dana',
      external_user_id: 'rep-42', externalUserId: 'rep-42', email: 'a@b.c',
      remote_number: '+13475550100', to: '+1 (347) 555-0100', from: 'anonymous', line_number: '+19175550111',
      message: 'failed for +13475550100 with eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlc2lnbmF0dXJl',
      nested: { deeper: { contact_name: 'X', number: '+13475550100' } }, list: ['+13475550100'],
      error: new Error('boom t_tok1abcdef.s3cretS3cretS3cret'), count: 3, ok: true, none: null, fn: () => 1, big: 10n, circular,
      deep: { a: { b: { c: { d: { e: 1 } } } } },
    })
    const text = JSON.stringify(out)
    for (const bad of ['Dana', 'rep-42', 'a@b.c', '3475550100', '9175550111', 'eyJ', 's3cret', 't_abc']) expect(text, bad).not.toContain(bad)
    expect(out['remote_number']).toBe('•••• 0100')
    expect(out['from']).toBe('anonymous')
    expect(out['count']).toBe(3)
    expect(out['fn']).toBe('[function]')
    expect(out['big']).toBe('10')
    expect((out['circular'] as Record<string, unknown>)['self']).toBe('[circular]')
    expect(JSON.stringify(out['deep'])).toContain('[object]')
  })

  test('never throws', () => {
    const evil = new Proxy({}, { ownKeys: () => { throw new Error('x') } })
    expect(redactFields(evil as Record<string, unknown>)).toEqual({ redaction: 'failed' })
  })
})

describe('createLog', () => {
  test('writes redacted entries at the level and above; a throwing logger never breaks the SDK', () => {
    const entries: [string, LogEntry][] = []
    const log = createLog({
      level: 'info',
      logger: { error: (e) => entries.push(['error', e]), warn: (e) => entries.push(['warn', e]), info: (e) => entries.push(['info', e]), debug: (e) => entries.push(['debug', e]) },
    })
    log.debug('call.state', { a: 1 })
    log.info('call.state', { contact_name: 'Dana' })
    log.warn('backend.failure')
    log.info('backend.failure', { call: 'end', status: 404, code: 'call_not_found', routine: true, request_id: 'req_1', token: 'eyJhbGciOiJIUzI1NiJ9.e30.x' })
    log.error('dialer.error', { to: '+13475550100' })
    expect(entries.map(([l]) => l)).toEqual(['info', 'warn', 'info', 'error'])
    // A routine (info/debug) backend.failure is redacted like any other entry.
    expect(entries[2]?.[1].fields).toMatchObject({ call: 'end', status: 404, code: 'call_not_found', routine: true, request_id: 'req_1' })
    expect(JSON.stringify(entries[2]?.[1].fields)).not.toContain('eyJ')
    expect(entries[0]?.[1].fields['contact_name']).toBe('[redacted]')
    expect(log.enabled('debug')).toBe(false)
    expect(log.enabled('warn')).toBe(true)
    const broken = createLog({ logger: { error() { throw new Error('x') }, warn() {}, info() {}, debug() {} } })
    expect(() => broken.error('dialer.error')).not.toThrow()
  })

  test('defaults to the console at warn', () => {
    const log = createLog()
    expect(log.enabled('warn')).toBe(true)
    expect(log.enabled('info')).toBe(false)
  })
})
