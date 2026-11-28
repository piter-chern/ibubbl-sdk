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
