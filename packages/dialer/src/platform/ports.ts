// Platform ports: everything the SDK needs from the browser, as interfaces.
// Browser implementations live in browser.ts, test fakes in test/fakes/.
// This directory imports nothing outside itself.

/** Stops what it was returned for (a listener, a timer, a channel). Idempotent. */
export type Cancel = () => void

/** The wall clock, in ms since the epoch. */
export interface Clock {
  now(): number
}

/** Timers. */
export interface Scheduler {
  setTimeout(fn: () => void, ms: number): Cancel
}

/** A small string store (sessionStorage in a browser). */
export interface KeyValueStorage {
  get(key: string): string | null
  set(key: string, value: string): void
  remove(key: string): void
}

/** A same-origin channel between tabs (BroadcastChannel). */
export interface TabChannel {
  post(message: unknown): void
  onMessage(listener: (message: unknown) => void): Cancel
  close(): void
}

/** Page lifecycle events. Listeners run in registration order. */
export interface PageLifecycle {
  onPageHide(listener: (event: { persisted: boolean }) => void): Cancel
  onPageShow(listener: (event: { persisted: boolean }) => void): Cancel
  onVisible(listener: () => void): Cancel
  onResume(listener: () => void): Cancel
  onOnline(listener: () => void): Cancel
  onOffline(listener: () => void): Cancel
  isOnline(): boolean
  /** Arms (a message) or disarms (null) a "leave page?" prompt. Prompt only:
   *  never any teardown in beforeunload. */
  setLeavePrompt(message: string | null): void
}

/** A fire-and-forget request that outlives the page (sendBeacon, or a
 *  keepalive fetch). text/plain, so no CORS preflight. True when queued. */
export interface BeaconPort {
  send(url: string, body: string): boolean
}

/** The slice of a fetch Response the backend client reads. */
export interface ResponseLike {
  readonly status: number
  readonly ok: boolean
  readonly headers: { get(name: string): string | null }
  json(): Promise<unknown>
}

/** The fetch the backend client uses. */
export type FetchLike = (url: string, init: {
  method: string
  headers: Record<string, string>
  body?: string
  signal?: AbortSignal
  keepalive?: boolean
  credentials: 'omit'
  cache: 'no-store'
  referrerPolicy: 'no-referrer'
}) => Promise<ResponseLike>

/** A media track, as far as teardown goes. */
export interface TrackLike {
  readonly kind: string
  readonly readyState: 'live' | 'ended'
  stop(): void
}

/** A media stream, as far as teardown goes. */
export interface StreamLike {
  getTracks(): TrackLike[]
}

/** An audio/video device (MediaDeviceInfo). */
export type MediaDeviceLike = { deviceId: string; kind: string; label: string; groupId: string }

/** navigator.mediaDevices. */
export interface MediaDevicesPort {
  getUserMedia(constraints: { audio: boolean | { deviceId?: string } }): Promise<StreamLike>
  enumerateDevices(): Promise<MediaDeviceLike[]>
  onDeviceChange(listener: () => void): Cancel
}

/** A silent audio element: playing it inside a click unlocks media playback. */
export interface SilentAudioPort {
  play(): Promise<void>
}

/** Everything the SDK takes from the platform. */
export interface Platform {
  readonly clock: Clock
  readonly scheduler: Scheduler
  /** [0, 1), for jitter and ids. */
  readonly random: () => number
  readonly storage: KeyValueStorage | null
  readonly lifecycle: PageLifecycle
  readonly beacon: BeaconPort
  readonly fetch: FetchLike
  /** A tab channel, or null when the browser has none. */
  readonly channel: (name: string) => TabChannel | null
  readonly mediaDevices: MediaDevicesPort | null
  readonly silentAudio: SilentAudioPort | null
}
