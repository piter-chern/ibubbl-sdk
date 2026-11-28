// Fake media: every track handed out is recorded, so teardown tests can
// assert each one ended.

import type { Cancel, MediaDeviceLike, MediaDevicesPort, SilentAudioPort, StreamLike, TrackLike } from '../../src/platform/ports.js'

/** A track that records stop(). */
export class FakeTrack implements TrackLike {
  readonly kind = 'audio'
  readyState: 'live' | 'ended' = 'live'
  constructor(readonly label: string) {}
  stop(): void {
    this.readyState = 'ended'
  }
}

/** navigator.mediaDevices with knobs. */
export class FakeMediaDevices implements MediaDevicesPort {
  readonly tracks: FakeTrack[] = []
  devices: MediaDeviceLike[] = [
    { deviceId: 'default', kind: 'audioinput', label: 'Default mic', groupId: 'g0' },
    { deviceId: 'mic-usb', kind: 'audioinput', label: 'USB mic', groupId: 'g1' },
    { deviceId: 'default', kind: 'audiooutput', label: 'Default speaker', groupId: 'g0' },
    { deviceId: 'spk-bt', kind: 'audiooutput', label: 'BT speaker', groupId: 'g2' },
  ]
  /** A DOMException name to reject getUserMedia with, or null. */
  deny: string | null = null
  readonly #listeners = new Set<() => void>()

  getUserMedia(): Promise<StreamLike> {
    if (this.deny) return Promise.reject(Object.assign(new Error('denied'), { name: this.deny }))
    const track = this.obtainTrack('probe')
    return Promise.resolve({ getTracks: () => [track] })
  }

  /** A track as the voice engine would open one for a call. */
  obtainTrack(label: string): FakeTrack {
    const t = new FakeTrack(label)
    this.tracks.push(t)
    return t
  }

  enumerateDevices(): Promise<MediaDeviceLike[]> {
    return Promise.resolve([...this.devices])
  }

  onDeviceChange(listener: () => void): Cancel {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** Unplugs a device and fires devicechange. */
  remove(deviceId: string, kind: 'audioinput' | 'audiooutput'): void {
    this.devices = this.devices.filter((d) => !(d.deviceId === deviceId && d.kind === kind))
    for (const l of [...this.#listeners]) l()
  }

  liveTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.readyState === 'live')
  }

  listenerCount(): number {
    return this.#listeners.size
  }
}

/** A silent audio element. */
export class FakeSilentAudio implements SilentAudioPort {
  plays = 0
  play(): Promise<void> {
    this.plays += 1
    return Promise.resolve()
  }
}
