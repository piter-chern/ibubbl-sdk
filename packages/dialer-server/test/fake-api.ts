// A fake iBubbl API on an injected fetch: queued replies (built from
// test/fixtures/backend-p3b.json, the shapes read from backend bfa8fea),
// every request recorded. With the queue empty a request hangs until its
// signal aborts, like a long poll with nothing new.

import type { FetchFunction } from '../src/index.js'
import fixture from './fixtures/backend-p3b.json'

export { fixture }

/** A test API key (never a real one). */
export const API_KEY = 'ib_pk_test0000000000000000000000000000000000000000000000000000000000'

/** One canned answer. */
export type Reply =
  | { status: number; body?: unknown; text?: string; headers?: Record<string, string> }
  | 'network-error'
  | 'hang'

/** A recorded request. */
export type Recorded = { url: URL; method: string; headers: Record<string, string>; body: unknown }

export class FakeApi {
  readonly requests: Recorded[] = []
  readonly queue: Reply[] = []
  /** Resolves the next time a request arrives. */
  #waiters: (() => void)[] = []

  readonly fetch: FetchFunction = async (input, init) => {
    this.requests.push({ url: new URL(input), method: init.method, headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) })
    for (const w of this.#waiters.splice(0)) w()
    const reply = this.queue.shift() ?? 'hang'
    if (reply === 'network-error') throw new TypeError('fetch failed')
    if (reply === 'hang') {
      return new Promise<Response>((_resolve, reject) => {
        if (init.signal.aborted) reject(init.signal.reason as Error)
        init.signal.addEventListener('abort', () => reject(init.signal.reason as Error), { once: true })
      })
    }
    const text = reply.text ?? (reply.body === undefined ? '' : JSON.stringify(reply.body))
    return new Response(text, { status: reply.status, headers: { 'Content-Type': 'application/json', ...reply.headers } })
  }

  /** Queues replies. */
  reply(...replies: Reply[]): this {
    this.queue.push(...replies)
    return this
  }

  /** Waits until `n` requests in total have arrived. */
  async waitForRequests(n: number): Promise<void> {
    while (this.requests.length < n) await new Promise<void>((r) => this.#waiters.push(r))
  }

  /** The `after` query parameter of request `i` (null when absent). */
  after(i: number): string | null {
    return this.requests[i]?.url.searchParams.get('after') ?? null
  }
}

/** A fixture error as a reply. */
export function errorReply(e: { status: number; body?: unknown; text?: string; headers?: Record<string, string> }): Reply {
  return { status: e.status, ...(e.body !== undefined ? { body: e.body } : {}), ...(e.text !== undefined ? { text: e.text } : {}), ...(e.headers ? { headers: e.headers } : {}) }
}
