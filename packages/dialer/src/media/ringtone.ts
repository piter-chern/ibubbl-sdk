// The incoming-call ringtone on or off (session option play_incoming_ringtone).

import type { AudioRoutingPort } from '../transport/audio-routing.js'

/** Applies the ringtone option; returns what is in effect. */
export function applyRingtone(routing: AudioRoutingPort, enabled: boolean): boolean {
  if (enabled) return true
  try {
    return !routing.setIncomingSound(false)
  } catch {
    return true
  }
}
