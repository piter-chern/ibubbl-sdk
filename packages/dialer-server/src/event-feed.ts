// EventFeedClient: reads GET /v1/event-feed (the account's call.* events, in
// order, from an opaque cursor) with the long poll, for a server that can't
// receive webhooks.
//
// Rules from the backend (v1_event_feed.py, services/event_feed.py):
// - `next_cursor` is never null: pass it back as `after`, even after an
//   empty page.
// - 410 cursor_expired: the cursor went unused for 7 days and events after it
//   may be gone: start again without `after` (the oldest event kept).
// - De-duplicate by `id`. The backend's `sequence` field is NOT the delivery
//   order (a late-committing event arrives after events with a larger
//   sequence) and is going away: it is neither required nor passed on.
// - 60 requests a minute per key; at most 2 long polls at once per account
//   (429 rate_limited, Retry-After).
// Delivery is at least once: an event can come again after a restart or a
// cursor that wasn't saved, so handle each `id` idempotently.

import { jittered } from '@ibubbl/dialer-protocol'
import { apiRequest, IbubblApiError, resolveServerOptions } from './http.js'
import type { ResolvedServerOptions, ServerOptions } from './http.js'

/** The event types the feed carries. */
export type FeedEventType = 'call.completed' | 'call.missed' | 'call.voicemail' | 'call.voicemail_transcribed'

/** Every feed event type. */
export const FEED_EVENT_TYPES: readonly FeedEventType[] = Object.freeze(['call.completed', 'call.missed', 'call.voicemail', 'call.voicemail_transcribed'])

/** One event: the same id and payload as the matching webhook. */
export type FeedEvent = {
  /** The webhook's `evt_…` id. De-duplicate by this (also across webhooks and the feed). */
  readonly id: string
  /** The event type. */
  readonly type: FeedEventType
  /** When the event was created (ISO 8601). */
  readonly created_at: string
  /** The public Call (as GET /v1/calls/{id} returns it) when the event fired. */
  readonly data: Readonly<Record<string, unknown>>
}

/** One page of new events. */
export type FeedPage = {
  /** Events not delivered before by this client, in the feed's order. */
  readonly events: readonly FeedEvent[]
  /** Where the next page starts; save it once you have handled `events`. */
  readonly cursor: string
  /** More events are waiting: ask again at once. */
  readonly hasMore: boolean
}

/** Options for `new EventFeedClient()`. */
export type EventFeedOptions = ServerOptions & {
  /** Only these types (default: all). With a filter the cursor still moves past the others. */
  readonly types?: readonly FeedEventType[]
  /** Events per page, 1–100 (default 100). */
  readonly limit?: number
  /** Long-poll seconds, 0–25 (default 25): with nothing new, the API holds the request this long. */
  readonly wait?: number
  /** Start from this cursor. When left out, `loadCursor()` is asked; with neither, the oldest event kept (7 days). */
  readonly cursor?: string | null
  /** Reads the cursor you saved (once, before the first request). */
  readonly loadCursor?: () => string | null | undefined | Promise<string | null | undefined>
  /** Saves the cursor; `run()` calls it after your handler finished each page. */
  readonly saveCursor?: (cursor: string) => void | Promise<void>
  /** The cursor expired (unused 7 days, 410 cursor_expired): the client restarts from the oldest event kept. */
  readonly onCursorExpired?: () => void
  /** `run()` hit a retryable error and tries again in `retryInMs` (Retry-After honoured). */
  readonly onRetry?: (error: IbubblApiError, retryInMs: number) => void
  /** How many event ids are remembered for de-duplication (default 10 000). */
  readonly rememberIds?: number
}

/** Backoff for retryable errors without a Retry-After, before jitter. */
export const FEED_RETRY_DELAYS_MS: readonly number[] = Object.freeze([1_000, 2_000, 4_000, 8_000, 16_000, 32_000])
/** The backoff's ceiling. */
export const FEED_RETRY_MAX_MS = 60_000
/** The shortest time between two requests that came back empty (guards a long poll that answers at once). */
export const FEED_IDLE_MIN_MS = 1_000
/** The pause between empty pages when `wait` is 0 (60 requests a minute is the key's limit). */
export const FEED_SHORT_POLL_MS = 2_000

type Page = { readonly data: readonly FeedEvent[]; readonly next_cursor: string; readonly has_more: boolean }
type WireEvent = { id?: unknown; type?: unknown; created_at?: unknown; data?: unknown }

const TYPES = new Set<string>(FEED_EVENT_TYPES)

function readPage(body: unknown, requestId: string | null): Page {
  const b = body as { data?: unknown; next_cursor?: unknown; has_more?: unknown } | null
  const ok = !!b && typeof b === 'object'
    && Array.isArray(b.data)
    && typeof b.next_cursor === 'string' && b.next_cursor.length > 0
    && typeof b.has_more === 'boolean'
    && (b.data as unknown[]).every((e) => {
      const x = e as WireEvent | null
      return !!x && typeof x.id === 'string' && x.id.length > 0
        && typeof x.type === 'string' && typeof x.created_at === 'string' && !!x.data && typeof x.data === 'object'
    })
  if (!ok) throw new IbubblApiError(200, 'unknown_error', 'GET /v1/event-feed answered with an unexpected body.', { requestId })
  // Only the public fields: `sequence` (and anything new) is not passed on.
  const data = (b.data as Required<WireEvent>[]).map((e): FeedEvent => Object.freeze({
    id: e.id as string,
    type: e.type as FeedEventType,
    created_at: e.created_at as string,
    data: e.data as Readonly<Record<string, unknown>>,
  }))
  return { data, next_cursor: b.next_cursor as string, has_more: b.has_more as boolean }
}

/** Remembers the last `max` ids. */
class SeenIds {
  readonly #ids = new Set<string>()
  readonly #max: number
  constructor(max: number) {
    this.#max = max
  }
  has(id: string): boolean {
    return this.#ids.has(id)
  }
  add(id: string): void {
    if (this.#ids.has(id)) return
    this.#ids.add(id)
    if (this.#ids.size > this.#max) {
      const oldest = this.#ids.values().next().value
      if (oldest !== undefined) this.#ids.delete(oldest)
    }
  }
}

/** Waits `ms`, or rejects with the signal's reason when it aborts first. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason as Error)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

const STOPPED = Symbol('stopped')

/**
 * Reads your account's call events from the ordered event feed
 * (GET /v1/event-feed) with a long poll. **Server only**: it uses your API
 * key.
 *
 * `run(handler)` loops until `stop()`: it hands each new event to your
 * handler (one at a time, in order), saves the cursor after each page,
 * retries network errors, 429 and 5xx with jittered backoff (honouring
 * Retry-After), and restarts from the oldest kept event when the cursor
 * expired. Events are de-duplicated by `id`; delivery is still at least once
 * across restarts, so handle each id idempotently.
 *
 * @example
 * const feed = new EventFeedClient({
 *   apiKey: process.env.IBUBBL_API_KEY,
 *   loadCursor: () => db.get('ibubbl_feed_cursor'),
 *   saveCursor: (cursor) => db.set('ibubbl_feed_cursor', cursor),
 * })
 * process.on('SIGTERM', () => feed.stop())
 * await feed.run(async (event) => {
 *   if (event.type === 'call.completed') await recordCall(event.id, event.data)
 * })
 */
export class EventFeedClient {
  readonly #o: ResolvedServerOptions
  readonly #options: EventFeedOptions
  readonly #query: string
  readonly #wait: number
  readonly #seen: SeenIds
  #cursor: string | null = null
  #loaded = false
  #running = false
  #abort: AbortController | null = null

  /** A feed client; nothing is requested until `run()` or `nextPage()`. */
  constructor(options: EventFeedOptions) {
    this.#o = resolveServerOptions(options, 'EventFeedClient')
    const limit = options.limit ?? 100
    const wait = options.wait ?? 25
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TypeError('EventFeedClient: limit must be an integer from 1 to 100.')
    if (!Number.isInteger(wait) || wait < 0 || wait > 25) throw new TypeError('EventFeedClient: wait must be an integer from 0 to 25 (seconds).')
    const types: readonly unknown[] | null = options.types ?? null
    if (types !== null && (!Array.isArray(types) || types.length === 0 || types.some((t) => typeof t !== 'string' || !TYPES.has(t)))) {
      throw new TypeError(`EventFeedClient: types must be a non-empty list of ${FEED_EVENT_TYPES.join(', ')}.`)
    }
    const rememberIds = options.rememberIds ?? 10_000
    if (!Number.isInteger(rememberIds) || rememberIds < 1) throw new TypeError('EventFeedClient: rememberIds must be a positive integer.')
    const q = new URLSearchParams({ limit: String(limit), wait: String(wait) })
    if (types) q.set('types', [...new Set(types)].join(','))
    this.#query = q.toString()
    this.#wait = wait
    this.#seen = new SeenIds(rememberIds)
    this.#options = options
    if (options.cursor !== undefined) {
      this.#cursor = options.cursor
      this.#loaded = true
    }
  }

  /** The cursor the next request starts from (null: the oldest event kept). */
  get cursor(): string | null {
    return this.#cursor
  }

  /** True while `run()` is looping. */
  get running(): boolean {
    return this.#running
  }

  /**
   * One request (a long poll of `wait` seconds when nothing is new): the new
   * events and the next cursor. It moves this client's cursor and remembers
   * the ids, but saves nothing: persist `page.cursor` yourself after handling
   * the events. No retries: a failure rejects with an IbubblApiError (an
   * expired cursor restarts from the oldest event kept, as in `run()`).
   */
  async nextPage(signal?: AbortSignal): Promise<FeedPage> {
    if (this.#running) throw new Error('EventFeedClient: nextPage() while run() is looping.')
    const page = await this.#fetch(signal)
    const events = page.data.filter((e) => !this.#seen.has(e.id))
    for (const e of events) this.#seen.add(e.id)
    this.#cursor = page.next_cursor
    return { events, cursor: page.next_cursor, hasMore: page.has_more }
  }

  /**
   * Hands every new event to `handler`, in order, until `stop()`. Resolves
   * after `stop()`; rejects on an error retrying can't fix (401
   * `unauthorized`, 403 `event_feed_not_enabled`, 422 `invalid_cursor`, …),
   * or with what your handler or `saveCursor` threw. A page's cursor is saved
   * only after the handler finished all its events, so a failed handler
   * means that page comes again on the next `run()`.
   */
  async run(handler: (event: FeedEvent) => void | Promise<void>): Promise<void> {
    if (typeof handler !== 'function') throw new TypeError('EventFeedClient.run() takes a handler function.')
    if (this.#running) throw new Error('EventFeedClient: run() is already looping.')
    this.#running = true
    const abort = new AbortController()
    this.#abort = abort
    const signal = abort.signal
    let attempt = 0
    try {
      for (;;) {
        if (signal.aborted) return
        const started = Date.now()
        let page: Page
        try {
          page = await this.#fetch(signal)
          attempt = 0
        } catch (err) {
          if (signal.aborted) return
          if (!(err instanceof IbubblApiError) || !err.retryable) throw err
          const delay = this.#retryDelay(err, attempt)
          attempt += 1
          this.#options.onRetry?.(err, delay)
          if ((await this.#pause(delay, signal)) === STOPPED) return
          continue
        }
        for (const event of page.data) {
          if (this.#seen.has(event.id)) continue
          await handler(event)
          this.#seen.add(event.id)
        }
        this.#cursor = page.next_cursor
        await this.#options.saveCursor?.(page.next_cursor)
        if (page.has_more) continue
        if (page.data.length === 0) {
          const idle = this.#wait === 0 ? jittered(FEED_SHORT_POLL_MS, Math.random) : FEED_IDLE_MIN_MS - (Date.now() - started)
          if (idle > 0 && (await this.#pause(idle, signal)) === STOPPED) return
        }
      }
    } finally {
      this.#running = false
      if (this.#abort === abort) this.#abort = null
    }
  }

  /** Stops `run()`: an open long poll or backoff is cancelled, a running handler finishes first. */
  stop(): void {
    this.#abort?.abort(new Error('EventFeedClient stopped'))
  }

  async #pause(ms: number, signal: AbortSignal): Promise<typeof STOPPED | void> {
    try {
      await sleep(ms, signal)
    } catch {
      return STOPPED
    }
  }

  #retryDelay(err: IbubblApiError, attempt: number): number {
    if (err.retryAfterSeconds !== null) {
      // Never sooner than asked; spread up to 20% later so clients don't return together.
      return Math.round(err.retryAfterSeconds * 1000 * (1 + 0.2 * Math.random()))
    }
    const base = FEED_RETRY_DELAYS_MS[attempt] ?? FEED_RETRY_MAX_MS
    return Math.min(jittered(base, Math.random), FEED_RETRY_MAX_MS)
  }

  async #fetch(signal: AbortSignal | undefined): Promise<Page> {
    if (!this.#loaded) {
      const loaded = await this.#options.loadCursor?.()
      this.#cursor = typeof loaded === 'string' && loaded ? loaded : null
      this.#loaded = true
    }
    try {
      return await this.#get(this.#cursor, signal)
    } catch (err) {
      if (!(err instanceof IbubblApiError) || err.status !== 410 || err.code !== 'cursor_expired' || this.#cursor === null) throw err
      // Start again from the oldest event kept; ids already handled are still remembered.
      this.#cursor = null
      this.#options.onCursorExpired?.()
      return await this.#get(null, signal)
    }
  }

  async #get(cursor: string | null, signal: AbortSignal | undefined): Promise<Page> {
    const query = cursor === null ? this.#query : `after=${encodeURIComponent(cursor)}&${this.#query}`
    const res = await apiRequest(this.#o, {
      method: 'GET',
      path: `/v1/event-feed?${query}`,
      // The API holds the request up to `wait` seconds; allow for the network on top.
      timeoutMs: (this.#wait + 15) * 1000,
      signal,
    })
    return readPage(res.body, res.requestId)
  }
}
