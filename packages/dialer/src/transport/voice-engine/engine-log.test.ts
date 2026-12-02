import { describe, expect, test } from 'vitest'
import { rewriteEngineLine } from './engine-log.js'

// The same cases as the dashboard's tests/embed-dialer-log.test.mjs
// (neutralizeVendorText): the two copies of the rules must agree.
describe('rewriteEngineLine', () => {
  test.each([
    ['[TwilioVoice][WSTransport] Received websocket close event code: 1006. Reason: ',
      '[voice][WSTransport] Received websocket close event code: 1006. Reason: '],
    ['[TwilioVoice][WSTransport] Attempting to connect to wss://voice-js.roaming.twilio.com/signal',
      '[voice][WSTransport] Attempting to connect to voice-service'],
    ['[TwilioVoice][Call] Error: ConnectionError (31005): Error sent from gateway in HANGUP',
      '[voice][Call] Error: ConnectionError: Error sent from gateway in HANGUP'],
    ['[TwilioVoice][Call] Received an error from the gateway: {"code":31005,"message":"Error sent from gateway in HANGUP","nested":{"a":1}}',
      '[voice][Call] Received an error from the gateway: {"code":"[voice]","message":"Error sent from gateway in HANGUP","nested":{"a":1}}'],
    ['See https://www.twilio.com/docs/api/errors/31005 for details', 'See voice-service for details'],
    ['{"host":"chunderw-vpc-gll-ashburn.twilio.com","port":443}', '{"host":"voice-service","port":443}'],
    ['AccessTokenExpired (20104): Access Token expired or expiration date invalid',
      'AccessTokenExpired: Access Token expired or expiration date invalid'],
    ['TwilioError: AccessTokenInvalid (20101): Invalid Access Token', 'VoiceError: AccessTokenInvalid: Invalid Access Token'],
    ['twilio.js and TWILIO and Twilio', 'voice.js and VOICE and Voice'],
    // The 0.2.3 live test's forwarded line: the voice SDK's term for its call id.
    ['[TwilioVoice][Call] Received an error from a different callsid: undefined',
      '[voice][Call] Received an error from a different callid: undefined'],
    ['{"CallSid":"[redacted]","callSid":"x","call_sid":"y","CALLSID":"z"}',
      '{"CallId":"[redacted]","callId":"x","call_id":"y","CALLID":"z"}'],
  ])('rewrites %j', (input, want) => {
    const out = rewriteEngineLine(input)
    expect(out).toBe(want)
    expect(out).not.toMatch(/twilio/i)
  })

  test('JSON stays JSON', () => {
    expect(JSON.parse(rewriteEngineLine('{"code":31005,"nested":{"a":1}}'))).toEqual({ code: '[voice]', nested: { a: 1 } })
    expect(JSON.parse(rewriteEngineLine('{"CallSid":"[redacted]"}'))).toEqual({ CallId: '[redacted]' })
  })

  test.each([
    'GET http://localhost:31005/embed/dialer/token 500 at 2026-11-30T20:31:05.123Z',
    'call_id 3f6c2a1e-31005-4b1a and zip 20500, retry in 53000 ms',
    'Server (8080) and Timeout (12345) and port (31005)',
    '{"code":1006,"reason":""}',
    'Error: Failed to fetch\n    at fetchToken (https://app.ibubbl.com/_next/static/chunks/31005.js:1:200)',
    'CallSidCount and callsids and recallsid',
  ])('leaves %j unchanged', (line) => {
    expect(rewriteEngineLine(line)).toBe(line)
  })
})
