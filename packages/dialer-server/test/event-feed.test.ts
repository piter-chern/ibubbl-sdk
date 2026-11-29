// EventFeedClient against the backend's real page and error shapes (fixture
// from bfa8fea): the cursor, the long poll, 410 → restart, de-duplication
// by id (never by sequence), and backoff on 429/503 honouring Retry-After.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { FEED_RETRY_DELAYS_MS } from '../src/event-feed.js'
import { EventFeedClient, FEED_EVENT_TYPES, IbubblApiError } from '../src/index.js'
import type { EventFeedOptions, FeedEvent } from '../src/index.js'
import { API_KEY, errorReply, FakeApi, fixture } from './fake-api.js'
import type { Reply } from './fake-api.js'

const page = (p: { data: unknown[]; next_cursor: string; has_more: boolean }): Reply => ({ status: 200, body: { data: p.data, next_cursor: p.next_cursor, has_more: p.has_more } })
const FIRST = page(fixture.feed_first_page)
const LATE = page(fixture.feed_late_page)
const EMPTY = page(fixture.feed_empty_page)
const C1 = fixture.feed_first_page.next_cursor
const C2 = fixture.feed_late_page.next_cursor
const C3 = fixture.feed_empty_page.next_cursor
const short = (id: string) => id.slice(-1)

function client(api: FakeApi, extra: Partial<EventFeedOptions> = {}) {
  return new EventFeedClient({ apiKey: API_KEY, fetch: api.fetch, ...extra })
}

/** Advances fake time in small steps until `cond` holds. */
async function until(cond: () => boolean, maxMs = 120_000): Promise<void> {
  for (let t = 0; !cond(); t += 10) {
    if (t > maxMs) throw new Error('condition never held')
    await vi.advanceTimersByTimeAsync(10)
  }
}

describe('EventFeedClient.nextPage()', () => {
  test('the first request has no cursor; then each request sends the previous next_cursor', async () => {
    const api = new FakeApi().reply(FIRST, LATE, EMPTY)
    const feed = client(api)
    expect(feed.cursor).toBeNull()
    const p1 = await feed.nextPage()
    expect(p1.cursor).toBe(C1)
    expect(p1.hasMore).toBe(true)
    expect(feed.cursor).toBe(C1)
    await feed.nextPage()
    const p3 = await feed.nextPage()
    expect(p3.events).toEqual([])
    expect(feed.cursor).toBe(C3)
    expect([api.after(0), api.after(1), api.after(2)]).toEqual([null, C1, C2])
    const q = api.requests[0]!.url
    expect(q.pathname).toBe('/v1/event-feed')
    expect(Object.fromEntries(q.searchParams)).toEqual({ limit: '100', wait: '25' })
    expect(api.requests[0]?.headers['Authorization']).toBe(`Bearer ${API_KEY}`)
    expect(api.requests.every((r) => !r.url.href.includes(API_KEY))).toBe(true)
  })

  test('keeps the feed\'s order, which is not sequence order', async () => {
    const feed = client(new FakeApi().reply(FIRST))
    const { events } = await feed.nextPage()
    expect(events.map((e) => short(e.id))).toEqual(['2', '1', '3'])
    // The backend's sequence for those three was 2, 1, 3: not the order, and not passed on.
    expect(fixture.feed_first_page.data.map((e) => e.sequence)).toEqual([2, 1, 3])
    expect(events.every((e) => !('sequence' in e))).toBe(true)
    expect(Object.keys(events[0]!).sort()).toEqual(['created_at', 'data', 'id', 'type'])
    expect(events[0]?.data).toEqual(fixture.feed_first_page.data[0]?.data)
  })

  test('a page without `sequence` (the backend is dropping it) is delivered, in nextPage() and run()', async () => {
    const strip = (p: typeof fixture.feed_first_page) => page({ ...p, data: p.data.map(({ sequence: _s, ...rest }) => rest) })
    const feed = client(new FakeApi().reply(strip(fixture.feed_first_page), strip(fixture.feed_late_page)))
    expect((await feed.nextPage()).events.map((e) => short(e.id))).toEqual(['2', '1', '3'])
    expect((await feed.nextPage()).events.map((e) => short(e.id))).toEqual(['4'])

    vi.useFakeTimers()
    try {
      const api = new FakeApi().reply(strip(fixture.feed_first_page))
      const looped = client(api)
      const seen: string[] = []
      const done = looped.run((e) => { seen.push(short(e.id)) })
      await until(() => api.requests.length === 2)
      expect(seen).toEqual(['2', '1', '3'])
      looped.stop()
      await done
    } finally {
      vi.useRealTimers()
    }
  })

  test('de-duplicates by id, NEVER by sequence: a late event with a smaller sequence is delivered, a repeated id is not', async () => {
    const feed = client(new FakeApi().reply(FIRST, LATE))
    await feed.nextPage()
    const { events } = await feed.nextPage()
    // evt 3 came again (dropped); evt 4 had sequence 1, below everything seen (delivered).
    expect(fixture.feed_late_page.data.map((e) => [short(e.id), e.sequence])).toEqual([['3', 3], ['4', 1]])
    expect(events.map((e) => short(e.id))).toEqual(['4'])
  })

  test('remembers at most rememberIds ids (oldest forgotten first)', async () => {
    const feed = client(new FakeApi().reply(FIRST, FIRST), { rememberIds: 2 })
    await feed.nextPage()
    const again = await feed.nextPage()
    // Remembered: 1 and 3 (2 was the oldest); 2 comes again.
    expect(again.events.map((e) => short(e.id))).toEqual(['2'])
  })

  test('types, limit and wait go into the query', async () => {
    const api = new FakeApi().reply(EMPTY)
    await client(api, { types: ['call.missed', 'call.completed', 'call.missed'], limit: 10, wait: 0 }).nextPage()
    expect(Object.fromEntries(api.requests[0]!.url.searchParams)).toEqual({ limit: '10', wait: '0', types: 'call.missed,call.completed' })
  })

  test('starts from options.cursor, else loadCursor() (asked once), else the oldest event kept', async () => {
    const a = new FakeApi().reply(EMPTY, EMPTY)
    const loadCursor = vi.fn(async () => C1)
    const viaLoad = client(a, { loadCursor })
    await viaLoad.nextPage()
    await viaLoad.nextPage()
    expect(loadCursor).toHaveBeenCalledTimes(1)
    expect([a.after(0), a.after(1)]).toEqual([C1, C3])

    const b = new FakeApi().reply(EMPTY)
    const ignored = vi.fn(() => C1)
    await client(b, { cursor: C2, loadCursor: ignored }).nextPage()
    expect(b.after(0)).toBe(C2)
    expect(ignored).not.toHaveBeenCalled()

    const c = new FakeApi().reply(EMPTY)
    await client(c, { loadCursor: () => null }).nextPage()
    expect(c.after(0)).toBeNull()
  })

  test('410 cursor_expired: restarts from the oldest event kept, at once, and tells you', async () => {
    const api = new FakeApi().reply(errorReply(fixture.feed_errors.cursor_expired), FIRST)
    const onCursorExpired = vi.fn()
    const feed = client(api, { cursor: C2, onCursorExpired })
    const { events } = await feed.nextPage()
    expect(onCursorExpired).toHaveBeenCalledTimes(1)
    expect([api.after(0), api.after(1)]).toEqual([C2, null])
    expect(events).toHaveLength(3)
    expect(feed.cursor).toBe(C1)
  })

  test('a 410 for a request without a cursor is not looped on', async () => {
    const api = new FakeApi().reply(errorReply(fixture.feed_errors.cursor_expired))
    const err = await client(api).nextPage().catch((e: unknown) => e) as IbubblApiError
    expect([err.status, err.code]).toEqual([410, 'cursor_expired'])
    expect(api.requests).toHaveLength(1)
  })

  test('no retries in nextPage(): errors reject with the backend\'s code', async () => {
    for (const [code, e] of Object.entries({ ...fixture.feed_errors, cursor_expired: undefined })) {
      if (!e) continue
      const err = await client(new FakeApi().reply(errorReply(e))).nextPage().catch((x: unknown) => x) as IbubblApiError
      expect(err, code).toBeInstanceOf(IbubblApiError)
      expect(err.status).toBe(e.status)
      expect(err.code).toBe(code === 'long_poll_cap' ? 'rate_limited' : code === 'unavailable' ? 'unknown_error' : code)
    }
  })

  test('a malformed page is unknown_error', async () => {
    const err = await client(new FakeApi().reply({ status: 200, body: { data: [{ id: 'evt_x' }], next_cursor: 'c', has_more: false } })).nextPage().catch((x: unknown) => x) as IbubblApiError
    expect(err.code).toBe('unknown_error')
    const err2 = await client(new FakeApi().reply({ status: 200, body: { data: [], next_cursor: null, has_more: false } })).nextPage().catch((x: unknown) => x) as IbubblApiError
    expect(err2.code).toBe('unknown_error')
  })

  test('bad options are refused', () => {
    const fetch = new FakeApi().fetch
    expect(() => new EventFeedClient({ apiKey: '', fetch })).toThrow(/API key/)
    expect(() => new EventFeedClient({ apiKey: API_KEY, fetch, limit: 0 })).toThrow(/limit/)
    expect(() => new EventFeedClient({ apiKey: API_KEY, fetch, limit: 101 })).toThrow(/limit/)
    expect(() => new EventFeedClient({ apiKey: API_KEY, fetch, wait: 26 })).toThrow(/wait/)
    expect(() => new EventFeedClient({ apiKey: API_KEY, fetch, wait: 1.5 })).toThrow(/wait/)
    expect(() => new EventFeedClient({ apiKey: API_KEY, fetch, types: [] })).toThrow(/types/)
    expect(() => new EventFeedClient({ apiKey: API_KEY, fetch, types: ['message.sent' as never] })).toThrow(/types/)
    expect(() => new EventFeedClient({ apiKey: API_KEY, fetch, rememberIds: 0 })).toThrow(/rememberIds/)
    expect(FEED_EVENT_TYPES).toEqual(['call.completed', 'call.missed', 'call.voicemail', 'call.voicemail_transcribed'])
  })
})

describe('EventFeedClient.run()', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('hands each new event to the handler in order and saves the cursor after each page; stop() ends the long poll', async () => {
    const api = new FakeApi().reply(FIRST, LATE, EMPTY)
    const log: string[] = []
    const feed = client(api, { saveCursor: async (c) => { log.push(`save ${c === C1 ? 'C1' : c === C2 ? 'C2' : c === C3 ? 'C3' : c}`) } })
    const done = feed.run(async (e: FeedEvent) => {
      await Promise.resolve()
      log.push(`event ${short(e.id)}`)
    })
    expect(feed.running).toBe(true)
    await until(() => api.requests.length === 4) // the 4th is an open long poll
    expect(log).toEqual(['event 2', 'event 1', 'event 3', 'save C1', 'event 4', 'save C2', 'save C3'])
    expect([api.after(0), api.after(1), api.after(2), api.after(3)]).toEqual([null, C1, C2, C3])
    feed.stop()
    await expect(done).resolves.toBeUndefined()
    expect(feed.running).toBe(false)
    expect(feed.cursor).toBe(C3)
  })

  test('has_more → asks again at once; an empty page that came back early waits out the 1 s minimum', async () => {
    const api = new FakeApi().reply(FIRST, EMPTY, EMPTY)
    const feed = client(api)
    const done = feed.run(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(api.requests).toHaveLength(2) // FIRST had has_more: no pause
    await vi.advanceTimersByTimeAsync(990)
    expect(api.requests).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(20)
    expect(api.requests).toHaveLength(3)
    feed.stop()
    await done
  })

  test('wait: 0 pauses ~2 s (jittered) between empty pages', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const api = new FakeApi().reply(EMPTY, EMPTY)
    const feed = client(api, { wait: 0 })
    const done = feed.run(() => {})
    await vi.advanceTimersByTimeAsync(1990)
    expect(api.requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20)
    expect(api.requests).toHaveLength(2)
    feed.stop()
    await done
  })

  test('429 (the long-poll cap) and 503: waits at least Retry-After, at most 20% more, then retries', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const api = new FakeApi().reply(errorReply(fixture.feed_errors.long_poll_cap), errorReply(fixture.feed_errors.unavailable), FIRST)
    const retries: [string, number, number][] = []
    const feed = client(api, { onRetry: (e, ms) => retries.push([e.code, e.status, ms]) })
    const seen: string[] = []
    const done = feed.run((e) => { seen.push(short(e.id)) })
    await vi.advanceTimersByTimeAsync(0)
    expect(retries).toEqual([['rate_limited', 429, 1200]])
    await vi.advanceTimersByTimeAsync(1190)
    expect(api.requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20)
    expect(api.requests).toHaveLength(2)
    expect(retries[1]).toEqual(['unknown_error', 503, 3599])
    await vi.advanceTimersByTimeAsync(2990)
    expect(api.requests).toHaveLength(2)
    await until(() => seen.length === 3)
    expect(api.after(2)).toBeNull() // the cursor did not move on errors
    feed.stop()
    await done
  })

  test('429 rate_limited with Retry-After 7 → ~7 s', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const api = new FakeApi().reply(errorReply(fixture.feed_errors.rate_limited), EMPTY)
    const delays: number[] = []
    const feed = client(api, { onRetry: (_e, ms) => delays.push(ms) })
    const done = feed.run(() => {})
    await vi.advanceTimersByTimeAsync(6990)
    expect(api.requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20)
    expect(api.requests).toHaveLength(2)
    expect(delays).toEqual([7000])
    feed.stop()
    await done
  })

  test('network errors without Retry-After back off on the jittered schedule, and reset after a success', async () => {
    let r = 0
    const randoms = [0, 1, 0.5, 0.5, 0.5]
    vi.spyOn(Math, 'random').mockImplementation(() => randoms[r++ % randoms.length] ?? 0.5)
    const api = new FakeApi().reply('network-error', 'network-error', 'network-error', EMPTY, 'network-error')
    const delays: number[] = []
    const feed = client(api, { onRetry: (e, ms) => { expect(e.code).toBe('connection_failed'); delays.push(ms) } })
    const done = feed.run(() => {})
    await until(() => delays.length === 4)
    // 1 s −30%, 2 s +30%, 4 s ±0; after the success the schedule starts again at 1 s.
    expect(delays).toEqual([Math.round(FEED_RETRY_DELAYS_MS[0]! * 0.7), Math.round(FEED_RETRY_DELAYS_MS[1]! * 1.3), FEED_RETRY_DELAYS_MS[2], FEED_RETRY_DELAYS_MS[0]])
    feed.stop()
    await done
  })

  test('the backoff is capped at 60 s', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1)
    const api = new FakeApi().reply(...Array<Reply>(9).fill('network-error'))
    const delays: number[] = []
    const feed = client(api, { onRetry: (_e, ms) => delays.push(ms) })
    const done = feed.run(() => {})
    await until(() => delays.length === 9, 600_000)
    expect(Math.max(...delays)).toBe(60_000)
    expect(delays.slice(-3)).toEqual([60_000, 60_000, 60_000])
    feed.stop()
    await done
  })

  test('410 during run(): restarts from the oldest event kept; events already handled are not handed over again', async () => {
    const api = new FakeApi().reply(FIRST, errorReply(fixture.feed_errors.cursor_expired), FIRST, LATE)
    const onCursorExpired = vi.fn()
    const seen: string[] = []
    const feed = client(api, { onCursorExpired })
    const done = feed.run((e) => { seen.push(short(e.id)) })
    await until(() => api.requests.length === 5)
    expect(onCursorExpired).toHaveBeenCalledTimes(1)
    expect([api.after(1), api.after(2)]).toEqual([C1, null])
    expect(seen).toEqual(['2', '1', '3', '4'])
    feed.stop()
    await done
  })

  test.each(['unauthorized', 'event_feed_not_enabled', 'invalid_cursor'] as const)('%s is fatal: run() rejects and stops', async (code) => {
    const api = new FakeApi().reply(errorReply(fixture.feed_errors[code]), FIRST)
    const onRetry = vi.fn()
    const done = client(api, { onRetry }).run(() => {})
    const err = await done.catch((e: unknown) => e) as IbubblApiError
    expect(err).toBeInstanceOf(IbubblApiError)
    expect(err.code).toBe(code)
    expect(err.retryable).toBe(false)
    expect(onRetry).not.toHaveBeenCalled()
    expect(api.requests).toHaveLength(1)
  })

  test('a handler that throws: run() rejects with it, that page\'s cursor is not saved, and the next run() resumes at the failed event', async () => {
    const api = new FakeApi().reply(FIRST, FIRST)
    const saves: string[] = []
    const feed = client(api, { saveCursor: (c) => { saves.push(c) } })
    const boom = new Error('db down')
    const handled: string[] = []
    const err = await feed.run((e) => {
      if (short(e.id) === '1') throw boom
      handled.push(short(e.id))
    }).catch((x: unknown) => x)
    expect(err).toBe(boom)
    expect(saves).toEqual([])
    expect(feed.cursor).toBeNull()
    expect(feed.running).toBe(false)

    const done = feed.run((e) => { handled.push(short(e.id)) })
    await until(() => api.requests.length === 3)
    expect(api.after(1)).toBeNull() // the same page again
    expect(handled).toEqual(['2', '1', '3']) // 2 was not handed over twice
    expect(saves).toEqual([C1])
    feed.stop()
    await done
  })

  test('saveCursor failing rejects run()', async () => {
    const boom = new Error('disk full')
    const err = await client(new FakeApi().reply(FIRST), { saveCursor: () => { throw boom } }).run(() => {}).catch((x: unknown) => x)
    expect(err).toBe(boom)
  })

  test('a malformed page is fatal in run()', async () => {
    const err = await client(new FakeApi().reply({ status: 200, body: { nope: true } })).run(() => {}).catch((x: unknown) => x) as IbubblApiError
    expect(err.code).toBe('unknown_error')
  })

  test('stop() during a backoff ends run() at once; stop() before run() does nothing', async () => {
    const api = new FakeApi().reply('network-error')
    const feed = client(api)
    feed.stop()
    const done = feed.run(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(api.requests).toHaveLength(1)
    feed.stop()
    await expect(done).resolves.toBeUndefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.requests).toHaveLength(1)
  })

  test('one loop at a time; no nextPage() while it runs; the handler must be a function', async () => {
    const feed = client(new FakeApi())
    const done = feed.run(() => {})
    await expect(feed.run(() => {})).rejects.toThrow(/already looping/)
    await expect(feed.nextPage()).rejects.toThrow(/while run\(\)/)
    feed.stop()
    await done
    await expect(feed.run(null as never)).rejects.toThrow(/handler/)
  })
})
