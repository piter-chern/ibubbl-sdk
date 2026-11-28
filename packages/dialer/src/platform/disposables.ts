// The disposal registry (plan §6A "Leaks"): every listener, timer, media
// track and tab channel is registered with a scope ('dialer' or
// 'call:<callRef>'). A call's end disposes its scope; destroy() disposes
// everything. The leak test asserts zero left after 50 cycles.

import type { Cancel } from './ports.js'

/** What kind of resource an entry holds (counted separately by the leak test). */
export type ResourceKind = 'listener' | 'timer' | 'track' | 'channel'

/** The scope a dialer-wide resource lives in. */
export const DIALER_SCOPE = 'dialer'

/** The scope of one call's resources. */
export const callScope = (callRef: string): string => `call:${callRef}`

type Entry = { scope: string; kind: ResourceKind; dispose: () => void }

/** Tracks disposables by scope. */
export class DisposalRegistry {
  readonly #entries = new Set<Entry>()

  /** Registers a resource; the returned function disposes it now (once). */
  add(scope: string, kind: ResourceKind, dispose: () => void): Cancel {
    const entry: Entry = { scope, kind, dispose }
    this.#entries.add(entry)
    return () => {
      if (!this.#entries.delete(entry)) return
      safely(dispose)
    }
  }

  /** Disposes every resource in a scope. */
  disposeScope(scope: string): void {
    for (const entry of [...this.#entries]) {
      if (entry.scope !== scope) continue
      this.#entries.delete(entry)
      safely(entry.dispose)
    }
  }

  /** Disposes everything. */
  disposeAll(): void {
    for (const entry of [...this.#entries]) {
      this.#entries.delete(entry)
      safely(entry.dispose)
    }
  }

  /** How many resources are registered (of one kind, or all). */
  count(kind?: ResourceKind): number {
    let n = 0
    for (const entry of this.#entries) if (!kind || entry.kind === kind) n += 1
    return n
  }
}

function safely(fn: () => void): void {
  try {
    fn()
  } catch {
    // a dispose that throws must not stop the others
  }
}

/** A timer registered in the registry: it leaves the registry when it fires
 *  or when its scope is disposed. */
export function registeredTimer(
  registry: DisposalRegistry,
  setTimer: (fn: () => void, ms: number) => Cancel,
  scope: string,
  fn: () => void,
  ms: number,
): Cancel {
  let cancelTimer: Cancel = () => {}
  let fired = false
  const release = registry.add(scope, 'timer', () => {
    if (!fired) cancelTimer()
  })
  cancelTimer = setTimer(() => {
    fired = true
    release()
    fn()
  }, ms)
  return release
}
