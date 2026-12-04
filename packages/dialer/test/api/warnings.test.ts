// The exported warning lists name exactly what the SDK raises.
import { describe, expect, expectTypeOf, test } from 'vitest'
import { CALL_WARNINGS, DIALER_WARNINGS } from '../../src/index.js'
import type { Call, CallSnapshot, CallWarningName, DialerSnapshot, DialerWarningName } from '../../src/index.js'
import { NO_AUDIO_WARNING } from '../../src/state/call-machine.table.js'
import { DESTROY_WHILE_RINGING, OFFLINE, REGISTRATION_LOST } from '../../src/state/dialer-machine.js'

describe('CALL_WARNINGS / DIALER_WARNINGS', () => {
  test('every entry has a name, a meaning and a UI hint; names are unique', () => {
    for (const list of [CALL_WARNINGS, DIALER_WARNINGS]) {
      expect(new Set(list.map((w) => w.name)).size).toBe(list.length)
      for (const w of list) {
        expect(w.name).toMatch(/^[a-z0-9_-]+$/)
        expect(w.meaning.length).toBeGreaterThan(10)
        expect(w.ui.length).toBeGreaterThan(5)
      }
    }
  })

  test('the SDK\'s own names are the ones its code raises', () => {
    const call = CALL_WARNINGS.map((w) => w.name as string)
    const dialer = DIALER_WARNINGS.map((w) => w.name as string)
    for (const n of [NO_AUDIO_WARNING, 'input_device_lost', 'output_device_lost']) expect(call).toContain(n)
    for (const n of [REGISTRATION_LOST, OFFLINE, DESTROY_WHILE_RINGING, 'audio_blocked', 'session_mismatch', 'input_device_lost', 'output_device_lost']) expect(dialer).toContain(n)
  })

  test('the warning lists on Call and the snapshots are typed with these names (and stay open to new ones)', () => {
    type CallItem = CallSnapshot['warnings'][number]
    type DialerItem = DialerSnapshot['warnings'][number]
    expectTypeOf<CallItem>().toEqualTypeOf<CallWarningName | (string & {})>()
    expectTypeOf<Call['warnings'][number]>().toEqualTypeOf<CallItem>()
    expectTypeOf<DialerItem>().toEqualTypeOf<DialerWarningName | (string & {})>()
    expectTypeOf<'no_audio'>().toExtend<CallItem>()
    expectTypeOf<'registration_lost'>().toExtend<DialerItem>()
    // a name a later version adds still type-checks, and the list reads like any string list
    expectTypeOf<'some_future_warning'>().toExtend<CallItem>()
    expectTypeOf<DialerSnapshot['warnings']>().toExtend<readonly string[]>()
  })
})
