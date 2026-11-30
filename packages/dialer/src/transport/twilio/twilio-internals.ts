// "Let go of a call Twilio closed without a word" (#479), ported from the
// dashboard's lib/embed-dialer-api.ts (origin/main 91bab12).
//
// When Twilio's signalling drops before a call was answered (no reconnect
// token yet), the Voice SDK (2.18.3 call.js _onTransportClose) marks the call
// closed and emits nothing else. It never closes the call's media, and a later
// disconnect() returns early on a closed call. So the microphone and the
// PeerConnection stay open, and the Device keeps the dead call as its active
// one. The SDK's own close path is mediaHandler.close() (stops the mic,
// closes the PeerConnection, then emits 'disconnect'). No public API reaches
// it for a closed call, so this calls it once, guarded, and only on that
// dead call:
//   - the call says 'closed' AND its media handler is not closed yet
//     (PeerConnection.close() is not idempotent);
//   - first the ICE-restart backoff is reset, so a pending restart timer
//     can't fire into the closed PeerConnection.
// Never throws. twilio-internals.test.ts pins the SDK version and the shape
// this relies on, so an SDK upgrade fails CI until this is re-checked.

/** The pinned SDK version every private-internals use was checked against. */
export const PINNED_TWILIO_VOICE_SDK = '2.18.3'

/** The private parts of a Twilio Call this touches, all optional. */
export type SilentlyClosedCall = {
  status?: () => string
  _mediaHandler?: { status?: unknown; close?: () => void } | null
  _mediaReconnectBackoff?: { reset?: () => void } | null
} | null | undefined

/** Closes the media of a call Twilio closed silently. True when it did. */
export function releaseSilentlyClosedCall(call: SilentlyClosedCall): boolean {
  try {
    if (!call || typeof call.status !== 'function' || call.status() !== 'closed') return false
    const media = call._mediaHandler
    if (!media || typeof media.close !== 'function' || media.status === 'closed') return false
    try {
      call._mediaReconnectBackoff?.reset?.()
    } catch {
      // best effort: the close below matters more
    }
    media.close()
    return true
  } catch {
    return false
  }
}

// "Send the registration again now" (live re-check on 0.2.1, call f9c1404b).
//
// While a call was live, the Device lost its registration and, back online,
// sent it again (2.18.3 device.js register → Registering → _sendPresence(true)).
// The server's 'ready' never came, so the Device sat in `registering` until its
// own REGISTRATION_INTERVAL timer (30 s, device.js _startRegistrationTimer)
// sent the presence again: the tab could not ring for those 30 s, though the
// call had ended long before. register() throws InvalidStateError in that
// state, and no public API re-sends the presence, so this calls the private
// _sendPresence(true) once, guarded: it re-sends the same 'register' message
// the timer would, and restarts that timer. Never throws; a rejection of its
// promise is swallowed. The tripwire pins its shape (twilio-tripwire.test.ts).

/** The private part of a Twilio Device this touches, optional. */
export type PresenceDevice = {
  readonly state?: string
  _sendPresence?: (presence: boolean) => Promise<void> | void
} | null | undefined

/** Re-sends the registration of a Device stuck in `registering`. True when it did. */
export function resendPresence(device: PresenceDevice): boolean {
  try {
    if (!device || device.state !== 'registering' || typeof device._sendPresence !== 'function') return false
    const sent = device._sendPresence(true)
    if (sent && typeof sent.catch === 'function') sent.catch(() => undefined)
    return true
  } catch {
    return false
  }
}
