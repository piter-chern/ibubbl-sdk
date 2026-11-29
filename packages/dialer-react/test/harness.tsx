// React test harness: real Dialers (through the provider) on the dialer
// package's own fakes, one fake voice transport per Dialer, and a root
// rendered with react-dom/client inside act().

import { act, StrictMode } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { vi } from 'vitest'
import { Dialer } from '@ibubbl/dialer'
import type { DialerLogEntry, DialerOptions } from '@ibubbl/dialer'
import { FakeBackend } from '../../dialer/test/fakes/fake-backend.js'
import { createFakePlatform } from '../../dialer/test/fakes/fake-platform.js'
import { FakeVoiceTransport } from '../../dialer/test/fakes/fake-transport.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Everything a React test needs. */
export type ReactHarness = ReturnType<typeof createReactHarness>

/** Fakes shared by every Dialer the provider creates (one transport each). */
export function createReactHarness() {
  const fp = createFakePlatform()
  const backend = new FakeBackend(fp.fetch, fp.scheduler)
  const transports: FakeVoiceTransport[] = []
  const logs: { level: string; entry: DialerLogEntry }[] = []
  const logger = {
    error: (entry: DialerLogEntry) => logs.push({ level: 'error', entry }),
    warn: (entry: DialerLogEntry) => logs.push({ level: 'warn', entry }),
    info: (entry: DialerLogEntry) => logs.push({ level: 'info', entry }),
    debug: (entry: DialerLogEntry) => logs.push({ level: 'debug', entry }),
  }
  const options = {
    tokenProvider: backend.provider,
    logger,
    logLevel: 'debug',
    _testing: {
      platform: fp.platform,
      transport: () => {
        const t = new FakeVoiceTransport(fp.order, fp.media, fp.lifecycle)
        transports.push(t)
        return Promise.resolve(t)
      },
    },
  } as DialerOptions
  /** Voice devices ever created, over every Dialer. */
  const devicesCreated = () => fp.order.entries.filter((e) => e === 'device.created').length
  return { ...fp, backend, transports, logs, options, devicesCreated }
}

/** Counts live `dialer.subscribe()` subscriptions (every Dialer), to prove none leaks. */
export function trackSubscriptions() {
  let live = 0
  let total = 0
  const original = Dialer.prototype.subscribe
  const spy = vi.spyOn(Dialer.prototype, 'subscribe').mockImplementation(function (this: Dialer, listener: () => void) {
    const off = original.call(this, listener)
    live += 1
    total += 1
    let done = false
    return () => {
      if (!done) {
        done = true
        live -= 1
      }
      off()
    }
  })
  return { live: () => live, total: () => total, restore: () => spy.mockRestore() }
}

/** Counts Dialers created and destroyed. */
export function trackDialers() {
  const created: Dialer[] = []
  const destroyed: Dialer[] = []
  const originalDestroy = Dialer.prototype.destroy
  const destroySpy = vi.spyOn(Dialer.prototype, 'destroy').mockImplementation(function (this: Dialer) {
    destroyed.push(this)
    return originalDestroy.call(this)
  })
  return {
    created,
    destroyed,
    /** Records a Dialer when a hook first sees it. */
    see(d: Dialer | null) {
      if (d && !created.includes(d)) created.push(d)
    },
    restore: () => destroySpy.mockRestore(),
  }
}

/** A mounted React tree. */
export type Mounted = {
  readonly root: Root
  readonly container: HTMLElement
  render(node: ReactNode): Promise<void>
  unmount(): Promise<void>
}

/** Mounts `node` (in StrictMode when asked) and flushes its effects. */
export async function mount(node: ReactNode, { strict = false } = {}): Promise<Mounted> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const wrap = (n: ReactNode) => (strict ? <StrictMode>{n}</StrictMode> : n)
  await act(async () => {
    root.render(wrap(node))
  })
  return {
    root,
    container,
    async render(next) {
      await act(async () => {
        root.render(wrap(next))
      })
    },
    async unmount() {
      await act(async () => {
        root.unmount()
      })
      container.remove()
    },
  }
}

/** Advances the fake clock inside act() (lets promises, timers and renders settle). */
export async function settle(h: ReactHarness, ms = 0): Promise<void> {
  await act(async () => {
    await h.scheduler.advance(ms)
  })
}
