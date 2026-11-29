// F8: the wire types match the published API (backend openapi/public.json, copied into
// test/fixtures/openapi-dialer-tokens.json): the same fields, and the same required ones.
import { describe, expect, test } from 'vitest'
import type { DialerLine, MintTokenRequest, MintTokenResponse } from '../src/index.js'
import openapi from './fixtures/openapi-dialer-tokens.json'

type Schema = { required?: string[]; properties: Record<string, unknown> }
const schemas = openapi.schemas as unknown as Record<string, Schema>

/** Every key of T, each marked required or optional, checked by the compiler against T. */
type KeyMap<T> = { [K in keyof Required<T>]: undefined extends T[K] ? 'optional' : 'required' }

const responseKeys: KeyMap<MintTokenResponse> = {
  token: 'required', session_id: 'required', expires_at: 'required', session_expires_at: 'required', lines: 'required',
  default_line_id: 'required', inbound: 'required', max_calls_per_token: 'required', play_incoming_ringtone: 'required',
  debug_log: 'required', allowance: 'required',
}
const requestKeys: KeyMap<MintTokenRequest> = {
  line_ids: 'required', default_line_id: 'optional', external_user_id: 'required', allowed_origins: 'required',
  inbound: 'optional', session_id: 'optional', ttl_seconds: 'optional', play_incoming_ringtone: 'optional', debug_log: 'optional',
}
const lineKeys: KeyMap<DialerLine> = { id: 'required', number: 'required' }

function check(name: string, keys: Record<string, 'required' | 'optional'>) {
  const s = schemas[name]
  if (!s) throw new Error(`no schema ${name}`)
  expect(Object.keys(keys).sort(), `${name} fields`).toEqual(Object.keys(s.properties).sort())
  const required = Object.entries(keys).filter(([, v]) => v === 'required').map(([k]) => k).sort()
  expect(required, `${name} required`).toEqual([...(s.required ?? [])].sort())
}

describe('MintToken types vs the published OpenAPI schema', () => {
  test('201 response (DialerToken)', () => check(openapi.response_schema, responseKeys))
  test('request body', () => check(openapi.request_schema, requestKeys))
  test('a line (DialerTokenLine)', () => check('DialerTokenLine', lineKeys))
})
