// One Dialer on the fakes, the way an app would build it (new Dialer())
// plus the internal test seam.

import { Dialer } from '../../src/index.js'
import type { DialerLogEntry, DialerOptions } from '../../src/index.js'
import { DisposalRegistry } from '../../src/platform/disposables.js'
import { FakeBackend } from './fake-backend.js'
import { createFakePlatform } from './fake-platform.js'
import { FakeVoiceTransport } from './fake-transport.js'

/** Everything a test needs. */
export type Harness = ReturnType<typeof createHarness>

/** A dialer on fresh fakes. */
export function createHarness(options: Partial<DialerOptions> & { seed?: number } = {}) {
  const fp = createFakePlatform(options.seed)
  const transport = new FakeVoiceTransport(fp.order, fp.media, fp.lifecycle)
  const backend = new FakeBackend(fp.fetch, fp.scheduler)
  const registry = new DisposalRegistry()
  const logs: { level: string; entry: DialerLogEntry }[] = []
  const logger = {
    error: (entry: DialerLogEntry) => logs.push({ level: 'error', entry }),
    warn: (entry: DialerLogEntry) => logs.push({ level: 'warn', entry }),
    info: (entry: DialerLogEntry) => logs.push({ level: 'info', entry }),
    debug: (entry: DialerLogEntry) => logs.push({ level: 'debug', entry }),
  }
  const { seed: _seed, ...rest } = options
  const dialer = new Dialer({
    tokenProvider: backend.provider,
    logger,
    logLevel: 'debug',
    ...rest,
    _testing: { platform: fp.platform, transport: () => Promise.resolve(transport), registry },
  } as DialerOptions)
  return { ...fp, transport, backend, registry, logs, dialer }
}

/** start() to ready. */
export async function startReady(h: Harness): Promise<void> {
  const p = h.dialer.start()
  await h.scheduler.advance(0)
  await p
}
