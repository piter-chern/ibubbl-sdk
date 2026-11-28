// Audio unlock (plan §3 audio rules, lab L6): browsers start the voice
// transport's AudioContext suspended, so the ringtone is silent with no
// error. enableAudio()/start() resume it — and play one silent <audio> —
// synchronously inside the click. audioPlayable means the context is
// 'running' (not just "not suspended": Safari also has 'interrupted').

import type { AudioContextStateName, AudioRoutingPort } from '../transport/audio-routing.js'
import type { SilentAudioPort } from '../platform/ports.js'

/** Audio unlock and the audioPlayable reading. */
export type AudioUnlock = {
  /** Synchronous part first (call inside the click); the promise settles later and never rejects. */
  unlock(): Promise<void>
  playable(): boolean
  state(): AudioContextStateName
}

/** Audio unlock over the transport's routing (null until it loaded). */
export function createAudioUnlock({ routing, silentAudio }: {
  routing: () => AudioRoutingPort | null
  silentAudio: SilentAudioPort | null
}): AudioUnlock {
  const state = (): AudioContextStateName => routing()?.audioContextState() ?? 'unavailable'
  return {
    unlock() {
      const work: Promise<unknown>[] = []
      try {
        const r = routing()
        if (r) work.push(r.resumeAudioContext())
      } catch {
        // resume refused: audioPlayable stays false and the app is told
      }
      try {
        if (silentAudio) work.push(silentAudio.play())
      } catch {
        // no element
      }
      return Promise.allSettled(work).then(() => undefined)
    },
    playable: () => state() === 'running',
    state,
  }
}
