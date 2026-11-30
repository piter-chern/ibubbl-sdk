// R7-1 (plan rev 8): unmounting <DialerProvider> while a call is in
// `incoming` destroys the Dialer, which drops that call from this page (other
// tabs and the dashboard keep ringing, lab F6). The Dialer warns
// `destroy_while_ringing` and writes exactly one console.warn, and teardown
// still completes.
// Its own file: the console warning is once per module instance (per page).

import { describe, expect, test, vi } from 'vitest'
import type { Call, Dialer } from '@ibubbl/dialer'
import { DialerProvider, useDialer } from '../src/index.js'
import type { DialerState } from '../src/index.js'
import { createReactHarness, mount, settle } from './harness.js'

function Probe({ seen }: { seen: DialerState[] }) {
  seen.push(useDialer())
  return null
}

describe('unmounting <DialerProvider> during a ringing call', () => {
  test('warns destroy_while_ringing with exactly one console.warn, and still tears down fully (Strict Mode)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const h = createReactHarness()
      const seen: DialerState[] = []
      // Strict Mode: its throw-away first Dialer is destroyed while nothing rings, so it must not warn.
      const m = await mount(<DialerProvider options={h.options}><Probe seen={seen} /></DialerProvider>, { strict: true })
      expect(warn).not.toHaveBeenCalled()
      const d = seen.at(-1)?.dialer as Dialer
      void d.start()
      await settle(h)
      expect(d.isReady).toBe(true)

      let ringing: Call | null = null
      d.on('incoming', (c) => { ringing = c })
      const transport = h.transports.find((t) => t.registerCalls > 0)!
      const fc = transport.ring('+13475550100', 'call_in_1')
      await settle(h)
      expect(seen.at(-1)?.incomingCalls).toHaveLength(1)
      const call = ringing as unknown as Call

      const warnings: string[] = []
      const closes: string[] = []
      let destroyed = 0
      d.on('warning', (w) => warnings.push(w))
      d.on('destroyed', () => { destroyed += 1 })
      call.on('closed', ({ reason }) => closes.push(reason))

      await m.unmount()
      await settle(h)

      expect(warnings).toEqual(['destroy_while_ringing'])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain('destroy() during a ringing call: this page can no longer answer it')
      expect(h.logs.some((l) => l.entry.event === 'dialer.warning' && l.entry.fields['warning'] === 'destroy_while_ringing')).toBe(true)
      // The ring was ignored here once, the call closed with one reason, and the Dialer is gone.
      expect(fc.commands.filter((c) => c === 'ignore')).toHaveLength(1)
      expect(closes).toEqual(['not_answered_here'])
      expect(destroyed).toBe(1)
      expect(d.status).toBe('destroyed')
      // Teardown completed.
      expect(h.lifecycle.listenerCount()).toBe(0)
      expect(h.lifecycle.prompt).toBeNull()
      expect(h.channels.open).toBe(0)
      expect(h.media.liveTracks()).toHaveLength(0)
      expect(transport.destroyCalls).toBe(1)
      expect(transport.listenerCount()).toBe(0)
    } finally {
      warn.mockRestore()
    }
  })
})
