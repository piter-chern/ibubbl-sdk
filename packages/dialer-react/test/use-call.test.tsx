// useCall(call): one call's snapshot; replacing a stale call switches in the
// same render, and the old call's later changes never reach the component.

import { describe, expect, test } from 'vitest'
import type { Call, CallSnapshot, Dialer } from '@ibubbl/dialer'
import { DialerProvider, useCall, useDialer } from '../src/index.js'
import { createReactHarness, mount, settle } from './harness.js'
import type { ReactHarness } from './harness.js'

type Render = { readonly call: Call | null; readonly snap: CallSnapshot | null }

function CallView({ call, renders }: { call: Call | null; renders: Render[] }) {
  const snap = useCall(call)
  renders.push({ call, snap })
  return <p>{snap ? `${snap.remoteNumber} ${snap.state}` : 'none'}</p>
}

let dialerRef: Dialer | null = null
function GrabDialer() {
  dialerRef = useDialer().dialer
  return null
}

async function readyDialer(h: ReactHarness, renders: Render[], call: Call | null = null) {
  const tree = (c: Call | null) => (
    <DialerProvider options={h.options}>
      <GrabDialer />
      <CallView call={c} renders={renders} />
    </DialerProvider>
  )
  const m = await mount(tree(call))
  const d = dialerRef as unknown as Dialer
  void d.start()
  await settle(h)
  expect(d.isReady).toBe(true)
  return { m, d, show: (c: Call | null) => m.render(tree(c)) }
}

const ring = async (h: ReactHarness, d: Dialer, from: string, id: string) => {
  let got: Call | null = null
  const off = d.on('incoming', (c) => { got = c })
  const fc = h.transports[0]!.ring(from, id)
  await settle(h)
  off()
  if (!got) throw new Error('no incoming call')
  return { call: got as Call, fc }
}

describe('useCall()', () => {
  test('null in, null out', async () => {
    const h = createReactHarness()
    const renders: Render[] = []
    const { m } = await readyDialer(h, renders)
    expect(renders.every((r) => r.snap === null)).toBe(true)
    expect(m.container.textContent).toBe('none')
    await m.unmount()
  })

  test('follows the call: ringing → open → closed, each snapshot the call\'s own (Object.is-stable)', async () => {
    const h = createReactHarness()
    const renders: Render[] = []
    const { m, d, show } = await readyDialer(h, renders)
    const { call, fc } = await ring(h, d, '+13475550100', 'call_in_1')
    await show(call)
    expect(renders.at(-1)?.snap).toBe(call.getSnapshot())
    expect(call.getSnapshot()).toBe(call.getSnapshot())
    expect(m.container.textContent).toBe('+13475550100 ringing')

    call.accept()
    fc.emit({ type: 'accepted' })
    await settle(h)
    expect(m.container.textContent).toBe('+13475550100 open')

    const n = renders.length
    await settle(h, 1000)
    expect(renders.length).toBe(n)

    call.hangup()
    await settle(h)
    expect(m.container.textContent).toBe('+13475550100 closed')
    expect(renders.at(-1)?.snap?.closeReason).toBe('completed')
    // A closed call keeps its last snapshot.
    expect(call.getSnapshot()).toBe(renders.at(-1)?.snap)
    await m.unmount()
  })

  test('replacing a stale call: the new call shows in the same render, the old call\'s changes are ignored', async () => {
    const h = createReactHarness()
    const renders: Render[] = []
    const { m, d, show } = await readyDialer(h, renders)
    const a = await ring(h, d, '+13475550100', 'call_in_a')
    const b = await ring(h, d, '+13475550101', 'call_in_b')
    expect(d.incomingCalls).toHaveLength(2)

    await show(a.call)
    expect(m.container.textContent).toBe('+13475550100 ringing')

    // Swap to B: the first render that receives B already shows B.
    const swapAt = renders.length
    await show(b.call)
    const afterSwap = renders.slice(swapAt)
    expect(afterSwap.length).toBeGreaterThan(0)
    for (const r of afterSwap) {
      expect(r.call).toBe(b.call)
      expect(r.snap?.remoteNumber).toBe('+13475550101')
    }
    expect(m.container.textContent).toBe('+13475550101 ringing')

    // The stale call A closes: B's view does not change.
    a.fc.emit({ type: 'cancelled' })
    await settle(h)
    expect(a.call.state).toBe('closed')
    expect(renders.slice(swapAt).every((r) => r.snap?.remoteNumber === '+13475550101' && r.snap.state === 'ringing')).toBe(true)
    expect(m.container.textContent).toBe('+13475550101 ringing')

    // Back to the closed A: its last snapshot, at once.
    const backAt = renders.length
    await show(a.call)
    expect(renders.slice(backAt).every((r) => r.snap === a.call.getSnapshot() && r.snap?.state === 'closed')).toBe(true)
    expect(m.container.textContent).toBe('+13475550100 closed')

    // And from a call to none.
    await show(null)
    expect(m.container.textContent).toBe('none')
    await m.unmount()
  })
})
