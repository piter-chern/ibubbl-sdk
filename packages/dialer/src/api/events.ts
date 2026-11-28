// A small typed event emitter. A listener that throws is reported to the
// log, never to the SDK (and never into the voice SDK's own handlers).

import type { Log } from '../log/logger.js'

/** Event name → the listener's argument tuple. */
export type EventMap = Record<string, readonly unknown[]>

/** A listener for one event. */
export type Listener<A extends readonly unknown[]> = (...args: A) => void

/** A typed emitter. */
export class TypedEmitter<E extends EventMap> {
  readonly #listeners = new Map<keyof E, Set<Listener<E[keyof E]>>>()
  readonly #log: Log | null

  /** An emitter that reports throwing listeners to `log`. */
  constructor(log: Log | null = null) {
    this.#log = log
  }

  /** Adds a listener; returns a function that removes it. */
  on<K extends keyof E>(event: K, listener: Listener<E[K]>): () => void {
    let set = this.#listeners.get(event)
    if (!set) {
      set = new Set()
      this.#listeners.set(event, set)
    }
    set.add(listener as Listener<E[keyof E]>)
    return () => this.off(event, listener)
  }

  /** Adds a listener that runs once. */
  once<K extends keyof E>(event: K, listener: Listener<E[K]>): () => void {
    const off = this.on(event, (...args: E[K]) => {
      off()
      listener(...args)
    })
    return off
  }

  /** Removes a listener. */
  off<K extends keyof E>(event: K, listener: Listener<E[K]>): void {
    this.#listeners.get(event)?.delete(listener as Listener<E[keyof E]>)
  }

  /** Calls every listener of `event`. */
  emit<K extends keyof E>(event: K, ...args: E[K]): void {
    const set = this.#listeners.get(event)
    if (!set) return
    for (const l of [...set]) {
      try {
        ;(l as Listener<E[K]>)(...args)
      } catch (err) {
        this.#log?.error('listener.threw', { event: String(event), error: err })
      }
    }
  }

  /** Removes every listener. */
  clear(): void {
    this.#listeners.clear()
  }

  /** How many listeners there are (all events). */
  listenerCount(): number {
    let n = 0
    for (const set of this.#listeners.values()) n += set.size
    return n
  }
}
