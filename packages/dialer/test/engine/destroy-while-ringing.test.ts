// R7-1 (plan rev 8): destroy() while a call is in `incoming` drops that call
// from this page (other tabs and the dashboard keep ringing, lab F6). The SDK
// ignores the call locally, warns (dialer warning + a log entry + ONE
// console.warn per page) and still tears everything down, without blocking or
// delaying it.
// Its own file: the console warning is once per module instance.

import { describe, expect, test, vi } from 'vitest'
import type { Call } from '../../src/index.js'
import { DESTROY_WHILE_RINGING_MESSAGE } from '../../src/engine/engine.js'
import { createHarness, startReady } from '../fakes/harness.js'

describe('destroy() during a ringing call', () => {
  test('ignores locally, warns once, closes the call with one reason, and still tears down fully', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const h = createHarness()
      await startReady(h)
      let call: Call | null = null
      h.dialer.on('incoming', (c) => { call = c })
      const fc = h.transport.ring('+13475550100', 'call_in_1')
      await h.scheduler.advance(0)
      const ringing = call as unknown as Call
      const warnings: string[] = []
      const closes: string[] = []
      let destroyed = 0
      h.dialer.on('warning', (w) => warnings.push(w))
      h.dialer.on('destroyed', () => { destroyed += 1 })
      ringing.on('closed', ({ reason }) => closes.push(reason))
      h.order.entries.length = 0

      const done = h.dialer.destroy()
      // Synchronous: the local ignore, the warning, the close and the teardown already happened.
      expect(fc.commands.filter((c) => c === 'ignore')).toHaveLength(1)
      expect(h.order.entries.indexOf('transport.ignore')).toBeLessThan(h.order.entries.indexOf('beacon /token/release'))
      expect(warnings).toEqual(['destroy_while_ringing'])
      expect(closes).toEqual(['not_answered_here'])
      expect(destroyed).toBe(1)
      await done
      expect(h.dialer.status).toBe('destroyed')
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(`[ibubbl] ${DESTROY_WHILE_RINGING_MESSAGE}`)
      expect(h.logs.some((l) => l.entry.event === 'dialer.warning' && l.entry.fields['warning'] === 'destroy_while_ringing')).toBe(true)
      // Full teardown.
      expect(h.registry.count()).toBe(0)
      expect(h.lifecycle.listenerCount()).toBe(0)
      expect(h.lifecycle.prompt).toBeNull()
      expect(h.transport.destroyCalls).toBe(1)
      expect(h.media.liveTracks()).toHaveLength(0)

      // A second dialer doing the same thing: the console warning stays one per page.
      const g = createHarness()
      await startReady(g)
      g.transport.ring('+13475550101', 'call_in_2')
      await g.scheduler.advance(0)
      const gw: string[] = []
      g.dialer.on('warning', (w) => gw.push(w))
      await g.dialer.destroy()
      expect(gw).toEqual(['destroy_while_ringing'])
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  test('no warning when nothing rings', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const h = createHarness()
      await startReady(h)
      const warnings: string[] = []
      h.dialer.on('warning', (w) => warnings.push(w))
      await h.dialer.destroy()
      expect(warnings).toEqual([])
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})
