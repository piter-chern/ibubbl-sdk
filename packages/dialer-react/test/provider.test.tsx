// <DialerProvider> + useDialer(): created in an effect, destroyed on unmount,
// Strict Mode's double mount (one voice device, nothing leaked), a stable
// snapshot (no useSyncExternalStore loop) and the latest tokenProvider.

import { act, Component, version as reactVersion } from 'react'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Dialer, DialerOptions, TokenRequest } from '@ibubbl/dialer'
import { DialerProvider, useCall, useDialer } from '../src/index.js'
import type { DialerState } from '../src/index.js'
import { createReactHarness, mount, settle, trackDialers, trackSubscriptions } from './harness.js'
import type { ReactHarness } from './harness.js'

/** Records every useDialer() result it renders with. */
function Probe({ seen }: { seen: DialerState[] }) {
  const state = useDialer()
  seen.push(state)
  return null
}

const last = <T,>(xs: readonly T[]): T => {
  const x = xs[xs.length - 1]
  if (x === undefined) throw new Error('nothing rendered')
  return x
}

async function startDialer(h: ReactHarness, d: Dialer): Promise<void> {
  let done = false
  void d.start().then(() => { done = true })
  await settle(h)
  expect(done).toBe(true)
}

const restores: (() => void)[] = []
afterEach(() => {
  while (restores.length) restores.pop()?.()
})

describe('<DialerProvider> and useDialer()', () => {
  test('creates one Dialer after the first render, then shares it; dialer is null on that first render', async () => {
    const h = createReactHarness()
    const seen: DialerState[] = []
    const m = await mount(<DialerProvider options={h.options}><Probe seen={seen} /></DialerProvider>)
    expect(seen[0]?.dialer).toBeNull()
    expect(seen[0]?.snapshot).toBeNull()
    expect(seen[0]?.activeCall).toBeNull()
    expect(seen[0]?.incomingCalls).toEqual([])
    const state = last(seen)
    expect(state.dialer).not.toBeNull()
    expect(state.snapshot).toBe(state.dialer?.getSnapshot())
    expect(state.snapshot?.status).toBe('idle')
    expect(h.transports).toHaveLength(1)
    await m.unmount()
  })

  test('the hooks throw outside a provider', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    restores.push(() => err.mockRestore())
    function Bare() {
      useDialer()
      return null
    }
    function BareCall() {
      useCall(null)
      return null
    }
    expect(() => renderToString(<Bare />)).toThrow('useDialer() must be used inside <DialerProvider>')
    expect(() => renderToString(<BareCall />)).toThrow('useCall() must be used inside <DialerProvider>')
  })

  test('server rendering creates no Dialer (new Dialer() needs a browser) and renders the children', () => {
    const h = createReactHarness()
    const seen: DialerState[] = []
    const html = renderToString(<DialerProvider options={h.options}><Probe seen={seen} /><p>app</p></DialerProvider>)
    expect(html).toContain('app')
    expect(seen.map((s) => s.dialer)).toEqual([null])
    expect(h.transports).toHaveLength(0)
  })

  test('re-renders when the snapshot changes, and the Dialer goes through start() to ready', async () => {
    const h = createReactHarness()
    const seen: DialerState[] = []
    const m = await mount(<DialerProvider options={h.options}><Probe seen={seen} /></DialerProvider>)
    const d = last(seen).dialer as Dialer
    await startDialer(h, d)
    expect(last(seen).snapshot?.status).toBe('ready')
    expect(last(seen).snapshot?.isReady).toBe(true)
    expect(last(seen).snapshot).toBe(d.getSnapshot())
    expect(h.devicesCreated()).toBe(1)
    await m.unmount()
  })

  test('destroy() on unmount: the Dialer is destroyed and every listener, channel and track is released', async () => {
    const h = createReactHarness()
    const dialers = trackDialers()
    restores.push(dialers.restore)
    const subs = trackSubscriptions()
    restores.push(subs.restore)
    const seen: DialerState[] = []
    const m = await mount(<DialerProvider options={h.options}><Probe seen={seen} /></DialerProvider>)
    const d = last(seen).dialer as Dialer
    await startDialer(h, d)
    expect(h.lifecycle.listenerCount()).toBeGreaterThan(0)
    expect(h.channels.open).toBe(1)
    expect(subs.live()).toBe(1)

    await m.unmount()
    await settle(h)
    expect(dialers.destroyed).toEqual([d])
    expect(d.status).toBe('destroyed')
    expect(h.lifecycle.listenerCount()).toBe(0)
    expect(h.channels.open).toBe(0)
    expect(h.media.liveTracks()).toHaveLength(0)
    expect(h.transports[0]?.destroyCalls).toBe(1)
    expect(h.transports[0]?.listenerCount()).toBe(0)
    expect(subs.live()).toBe(0)
  })

  test('Strict Mode double mount: one Dialer survives, the other is destroyed unstarted; one voice device; nothing leaks', async () => {
    // Reference: what one plain mount holds.
    const plain = createReactHarness()
    const plainSeen: DialerState[] = []
    const pm = await mount(<DialerProvider options={plain.options}><Probe seen={plainSeen} /></DialerProvider>)
    await startDialer(plain, last(plainSeen).dialer as Dialer)
    const plainListeners = plain.lifecycle.listenerCount()
    await pm.unmount()

    const h = createReactHarness()
    const dialers = trackDialers()
    restores.push(dialers.restore)
    const subs = trackSubscriptions()
    restores.push(subs.restore)
    const seen: DialerState[] = []
    const m = await mount(<DialerProvider options={h.options}><Probe seen={seen} /></DialerProvider>, { strict: true })

    // Strict Mode ran the creating effect twice: two Dialers built, the first destroyed at once.
    expect(h.transports).toHaveLength(2)
    expect(dialers.destroyed).toHaveLength(1)
    const survivor = last(seen).dialer as Dialer
    expect(survivor).not.toBeNull()
    expect(dialers.destroyed[0]).not.toBe(survivor)
    expect(dialers.destroyed[0]?.status).toBe('destroyed')
    // Children never rendered with the destroyed one.
    expect(seen.every((s) => s.dialer === null || s.dialer === survivor)).toBe(true)

    await startDialer(h, survivor)
    expect(h.devicesCreated()).toBe(1)
    expect(h.transports.filter((t) => t.registerCalls > 0)).toHaveLength(1)
    expect(h.lifecycle.listenerCount()).toBe(plainListeners)
    expect(h.channels.open).toBe(1)
    expect(subs.live()).toBe(1)

    await m.unmount()
    await settle(h)
    expect(dialers.destroyed).toHaveLength(2)
    expect(survivor.status).toBe('destroyed')
    expect(h.lifecycle.listenerCount()).toBe(0)
    expect(h.channels.open).toBe(0)
    expect(h.media.liveTracks()).toHaveLength(0)
    expect(h.transports.every((t) => t.listenerCount() === 0)).toBe(true)
    expect(subs.live()).toBe(0)
  })

  test('getSnapshot() is referentially stable, so useSyncExternalStore never loops (render count)', async () => {
    const err = vi.spyOn(console, 'error')
    restores.push(() => err.mockRestore())
    const h = createReactHarness()
    const seen: DialerState[] = []
    const m = await mount(<DialerProvider options={h.options}><Probe seen={seen} /></DialerProvider>, { strict: true })
    const d = last(seen).dialer as Dialer
    await startDialer(h, d)

    const snap = d.getSnapshot()
    expect(Object.is(d.getSnapshot(), snap)).toBe(true)
    expect(Object.is(d.getSnapshot(), d.getSnapshot())).toBe(true)

    // Nothing changes: no new snapshot, no render, the same useDialer() object.
    const renders = seen.length
    const state = last(seen)
    await settle(h, 1000)
    await act(async () => { h.lifecycle.fire('visible') })
    await settle(h)
    await m.render(<DialerProvider options={h.options}><Probe seen={seen} /></DialerProvider>)
    expect(Object.is(d.getSnapshot(), snap)).toBe(true)
    // The parent's re-render renders the Probe again (twice in Strict Mode), with the same result object.
    expect(seen.length - renders).toBeLessThanOrEqual(2)
    expect(seen.slice(renders).every((s) => s === state)).toBe(true)

    // A real change: a new snapshot, a new result.
    const before = seen.length
    const fc = h.transports[1]!.ring('+13475550100', 'call_in_1')
    await settle(h)
    expect(d.getSnapshot()).not.toBe(snap)
    expect(seen.length).toBeGreaterThan(before)
    expect(seen.length - before).toBeLessThanOrEqual(6)
    expect(last(seen).snapshot).toBe(d.getSnapshot())
    expect(last(seen).incomingCalls).toHaveLength(1)
    expect(last(seen).incomingCalls[0]?.remoteNumber).toBe('+13475550100')
    expect(last(seen).incomingCalls).toBe(last(seen).incomingCalls)
    fc.emit({ type: 'cancelled' })
    await settle(h)
    expect(last(seen).incomingCalls).toEqual([])

    expect(err.mock.calls.map((c) => String(c[0])).filter((s) => /getSnapshot|Maximum update depth|infinite loop/i.test(s))).toEqual([])
    await m.unmount()
  })

  test('activeCall is the Dialer\'s Call object for the active call', async () => {
    const h = createReactHarness()
    const seen: DialerState[] = []
    const m = await mount(<DialerProvider options={h.options}><Probe seen={seen} /></DialerProvider>)
    const d = last(seen).dialer as Dialer
    await startDialer(h, d)
    let placed: unknown = null
    void d.call('+13475550100').then((c) => { placed = c })
    await settle(h)
    expect(placed).not.toBeNull()
    expect(last(seen).activeCall).toBe(placed)
    expect(last(seen).activeCall).toBe(d.activeCall)
    await m.unmount()
  })

  test('options are read once; tokenProvider always calls the latest one passed', async () => {
    const h = createReactHarness()
    const calls: string[] = []
    const provider = (name: string) => (req: TokenRequest) => {
      calls.push(name)
      return h.backend.provider(req)
    }
    const seen: DialerState[] = []
    const opts = (name: string): DialerOptions => ({ ...h.options, tokenProvider: provider(name) })
    const m = await mount(<DialerProvider options={opts('first')}><Probe seen={seen} /></DialerProvider>)
    const d = last(seen).dialer as Dialer
    await m.render(<DialerProvider options={opts('second')}><Probe seen={seen} /></DialerProvider>)
    expect(last(seen).dialer).toBe(d)
    expect(h.transports).toHaveLength(1)
    await startDialer(h, d)
    expect(calls).toEqual(['second'])
    await m.unmount()
  })

  // Skipped on React 18 (CI's react-18 job): its development build reports an effect's error through a DOM
  // event trick that this test DOM (happy-dom) doesn't support, so the error escapes React's work loop
  // and leaves the root unusable ("Should not already be working"). The boundary path is React's own
  // behaviour; on 19 it is checked here.
  test.skipIf(!reactVersion.startsWith('19.'))('a missing tokenProvider is reported by new Dialer() to the nearest error boundary', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    restores.push(() => err.mockRestore())
    const h = createReactHarness()
    const bad = { ...h.options, tokenProvider: undefined } as unknown as DialerOptions
    const caught: unknown[] = []
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      override state = { failed: false }
      static getDerivedStateFromError() { return { failed: true } }
      override componentDidCatch(error: unknown) { caught.push(error) }
      override render() { return this.state.failed ? <p>failed</p> : this.props.children }
    }
    const m = await mount(<Boundary><DialerProvider options={bad}><p>app</p></DialerProvider></Boundary>)
    expect(String(caught[0])).toMatch(/tokenProvider/)
    expect(m.container.textContent).toBe('failed')
    expect(h.transports).toHaveLength(0)
    await m.unmount()
  })
})
