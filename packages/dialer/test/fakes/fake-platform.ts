// A fake platform: a manual clock + scheduler, storage, lifecycle (listeners
// run in registration order, like the browser), beacons, fetch, tab
// channels, media and a shared order log. Every fake counts what is still
// registered, for the leak test.

import type {
  BeaconPort, Cancel, FetchLike, KeyValueStorage, PageLifecycle, Platform, ResponseLike, TabChannel,
} from '../../src/platform/ports.js'
import { FakeMediaDevices, FakeSilentAudio } from './fake-media.js'

/** Everything the fakes did, in order (for ordering assertions). */
export class OrderLog {
  readonly entries: string[] = []
  push(entry: string): void {
    this.entries.push(entry)
  }
}

type Timer = { id: number; at: number; fn: () => void }

/** Manual time: advance() runs due timers in time order. */
export class FakeScheduler {
  now = Date.UTC(2026, 10, 28, 12, 0, 0)
  #seq = 0
  readonly #timers = new Map<number, Timer>()

  setTimeout(fn: () => void, ms: number): Cancel {
    const id = ++this.#seq
    this.#timers.set(id, { id, at: this.now + Math.max(0, ms), fn })
    return () => {
      this.#timers.delete(id)
    }
  }

  /** Moves time forward, running every timer that falls due (and any it schedules). */
  async advance(ms: number): Promise<void> {
    const end = this.now + ms
    for (;;) {
      await flushMicrotasks()
      const next = [...this.#timers.values()].filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!next) break
      this.#timers.delete(next.id)
      this.now = Math.max(this.now, next.at)
      next.fn()
    }
    this.now = end
    await flushMicrotasks()
  }

  pending(): number {
    return this.#timers.size
  }
}

/** Lets every queued promise callback run. */
export async function flushMicrotasks(rounds = 60): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

type Kind = 'pagehide' | 'pageshow' | 'visible' | 'resume' | 'online' | 'offline'

/** Page lifecycle with explicit dispatch. */
export class FakeLifecycle implements PageLifecycle {
  readonly #listeners: { kind: Kind; fn: (e: { persisted: boolean }) => void }[] = []
  online = true
  prompt: string | null = null
  promptChanges: (string | null)[] = []

  #add(kind: Kind, fn: (e: { persisted: boolean }) => void): Cancel {
    const entry = { kind, fn }
    this.#listeners.push(entry)
    return () => {
      const i = this.#listeners.indexOf(entry)
      if (i >= 0) this.#listeners.splice(i, 1)
    }
  }

  onPageHide(l: (e: { persisted: boolean }) => void): Cancel { return this.#add('pagehide', l) }
  onPageShow(l: (e: { persisted: boolean }) => void): Cancel { return this.#add('pageshow', l) }
  onVisible(l: () => void): Cancel { return this.#add('visible', () => l()) }
  onResume(l: () => void): Cancel { return this.#add('resume', () => l()) }
  onOnline(l: () => void): Cancel { return this.#add('online', () => l()) }
  onOffline(l: () => void): Cancel { return this.#add('offline', () => l()) }
  isOnline(): boolean { return this.online }
  setLeavePrompt(message: string | null): void {
    this.prompt = message
    this.promptChanges.push(message)
  }

  /** Runs the listeners of one event, synchronously, in registration order. */
  fire(kind: Kind, persisted = false): void {
    if (kind === 'online') this.online = true
    if (kind === 'offline') this.online = false
    for (const l of this.#listeners.filter((x) => x.kind === kind)) l.fn({ persisted })
  }

  listenerCount(): number {
    return this.#listeners.length
  }
}

/** Records beacons. */
export class FakeBeacon implements BeaconPort {
  readonly sent: { url: string; body: Record<string, unknown> }[] = []
  constructor(private readonly order: OrderLog) {}
  send(url: string, body: string): boolean {
    const parsed = JSON.parse(body) as Record<string, unknown>
    this.sent.push({ url, body: parsed })
    this.order.push(`beacon ${new URL(url).pathname.replace('/embed/dialer', '')}`)
    return true
  }
}

/** A canned response. */
export type FakeResponse = { status: number; body?: unknown; headers?: Record<string, string> }

/** A fake fetch routing "METHOD /path" (path relative to /embed/dialer, without the query) to handlers. */
export class FakeFetch {
  readonly requests: { method: string; path: string; body: unknown; headers: Record<string, string>; keepalive: boolean }[] = []
  readonly #routes = new Map<string, (body: unknown, path: string) => FakeResponse | Promise<FakeResponse> | 'network-error' | 'hang'>()
  inFlight = 0

  route(key: string, handler: (body: unknown, path: string) => FakeResponse | Promise<FakeResponse> | 'network-error' | 'hang'): void {
    this.#routes.set(key, handler)
  }

  readonly fetch: FetchLike = async (url, init) => {
    const u = new URL(url)
    const path = u.pathname.replace(/^\/embed\/dialer/, '')
    const body = init.body ? (JSON.parse(init.body) as unknown) : undefined
    this.requests.push({ method: init.method, path: path + u.search, body, headers: init.headers, keepalive: init.keepalive === true })
    const key = `${init.method} ${path}`
    const handler = this.#routes.get(key) ?? [...this.#routes.entries()].find(([k]) => matches(k, key))?.[1]
    if (!handler) return response({ status: 404, body: { detail: { error: 'not_found', message: `no fake route ${key}` } } })
    this.inFlight += 1
    try {
      const out = await handler(body, path)
      if (out === 'network-error') throw new TypeError('Failed to fetch')
      if (out === 'hang') {
        return await new Promise<ResponseLike>((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
      }
      return response(out)
    } finally {
      this.inFlight -= 1
    }
  }

  count(key: string): number {
    return this.requests.filter((r) => `${r.method} ${r.path.split('?')[0] ?? ''}` === key || matches(key, `${r.method} ${r.path.split('?')[0] ?? ''}`)).length
  }
}

const matches = (pattern: string, key: string): boolean =>
  new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') + '$').test(key)

function response(r: FakeResponse): ResponseLike {
  const headers = new Map(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    status: r.status,
    ok: r.status >= 200 && r.status < 300,
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    json: () => (r.body === undefined ? Promise.reject(new SyntaxError('no body')) : Promise.resolve(r.body)),
  }
}

/** Tab channels on one shared bus. */
export class FakeChannels {
  open = 0
  readonly #bus = new Set<{ name: string; deliver: (m: unknown) => void }>()

  create = (name: string): TabChannel => {
    this.open += 1
    const listeners = new Set<(m: unknown) => void>()
    const me = { name, deliver: (m: unknown) => listeners.forEach((l) => l(m)) }
    this.#bus.add(me)
    let closed = false
    return {
      post: (m) => {
        for (const other of this.#bus) if (other !== me && other.name === name) queueMicrotask(() => other.deliver(m))
      },
      onMessage: (l) => {
        listeners.add(l)
        return () => listeners.delete(l)
      },
      close: () => {
        if (closed) return
        closed = true
        this.open -= 1
        this.#bus.delete(me)
      },
    }
  }
}

/** Storage over a Map. */
export class FakeStorage implements KeyValueStorage {
  readonly map = new Map<string, string>()
  get(key: string): string | null { return this.map.get(key) ?? null }
  set(key: string, value: string): void { this.map.set(key, value) }
  remove(key: string): void { this.map.delete(key) }
}

/** One fake platform with handles on every part. */
export type FakePlatform = {
  platform: Platform
  scheduler: FakeScheduler
  lifecycle: FakeLifecycle
  beacon: FakeBeacon
  fetch: FakeFetch
  channels: FakeChannels
  storage: FakeStorage
  media: FakeMediaDevices
  silentAudio: FakeSilentAudio
  order: OrderLog
}

/** A fresh fake platform. `random` is a seeded LCG so ids and jitter are deterministic. */
export function createFakePlatform(seed = 42): FakePlatform {
  const order = new OrderLog()
  const scheduler = new FakeScheduler()
  const lifecycle = new FakeLifecycle()
  const beacon = new FakeBeacon(order)
  const fetch = new FakeFetch()
  const channels = new FakeChannels()
  const storage = new FakeStorage()
  const media = new FakeMediaDevices()
  const silentAudio = new FakeSilentAudio()
  let s = seed >>> 0
  const random = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
  const platform: Platform = {
    clock: { now: () => scheduler.now },
    scheduler: { setTimeout: (fn, ms) => scheduler.setTimeout(fn, ms) },
    random,
    storage,
    lifecycle,
    beacon,
    fetch: fetch.fetch,
    channel: channels.create,
    mediaDevices: media,
    silentAudio,
  }
  return { platform, scheduler, lifecycle, beacon, fetch, channels, storage, media, silentAudio, order }
}
