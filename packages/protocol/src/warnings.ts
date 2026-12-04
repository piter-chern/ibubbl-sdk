// Every warning the SDK can raise, with what it means and what a rep UI
// should do. Call warnings arrive on `call.on('warning' | 'warningCleared')`
// and in `call.warnings`; dialer warnings on `dialer.on('warning' |
// 'warningCleared')` and in `dialer.getSnapshot().warnings`. A warning stays
// in the list until its `warningCleared`.

/** One warning: its name, what it means, and what to show. */
export type WarningInfo<N extends string = string> = {
  readonly name: N
  readonly meaning: string
  readonly ui: string
}

/** An entry with its name kept literal (so the name types below are exact) and its text as plain strings. */
const w = <N extends string>(name: N, meaning: string, ui: string): WarningInfo<N> => ({ name, meaning, ui })

/**
 * Every call warning. The network and audio quality ones come from the voice
 * engine's own call monitoring (it raises and clears them); the last three are
 * the SDK's.
 */
export const CALL_WARNINGS = [
  w('high-rtt', 'Round-trip time is above 400 ms: speech lags.', 'Show a "poor connection" badge while raised.'),
  w('low-mos', 'The estimated call quality score (MOS) dropped below 3.', 'Show a "poor quality" badge while raised.'),
  w('high-jitter', 'Jitter is above 30 ms: audio may sound choppy.', 'Show a "poor connection" badge while raised.'),
  w('high-packet-loss', 'More than 1% of audio packets were lost in a sample.', 'Show a "poor connection" badge while raised.'),
  w('high-packets-lost-fraction', 'Average packet loss stayed above 3% over several seconds.', 'Show a "poor connection" badge while raised.'),
  w('low-bytes-received', 'No audio has been received for a few seconds (the network delivered nothing).', 'Tell the rep the other side may not be heard; it clears when audio flows.'),
  w('low-bytes-sent', 'No audio has been sent for a few seconds.', 'Tell the rep the other side may not hear them; check the microphone.'),
  w('constant-audio-input-level', 'The microphone level has not changed for 10 s while unmuted: it may be dead or blocked.', 'Suggest checking or switching the microphone.'),
  w('ice-connectivity-lost', 'The media connection dropped; the call is reconnecting.', 'Show "reconnecting" (the call usually also enters `reconnecting`).'),
  w('no_audio', 'No audio packets arrived in the first 10 s after the call was answered. Cleared as soon as audio flows.', 'Tell the rep the line may be silent; offer to hang up and retry.'),
  w('input_device_lost', 'The selected microphone disappeared mid-call; the SDK switched to the default one.', 'Show "microphone changed to default" until cleared.'),
  w('output_device_lost', 'The selected speaker disappeared mid-call; the SDK switched to the default one. Never raised where speaker selection is unsupported (Safari).', 'Show "speaker changed to default" until cleared.'),
] as const

/** Every dialer warning. */
export const DIALER_WARNINGS = [
  w('registration_lost', 'The dialer lost its registration for incoming calls: another tab took one of the 10 slots and the one automatic retry failed, or the tab was frozen in the background (Safari) long enough for its calling credentials to expire. A frozen tab registers again by itself and the warning clears; otherwise it stays until reconnect().', 'Show "not receiving calls" with a button that calls dialer.reconnect().'),
  w('offline', 'The browser is offline.', 'Show "offline"; it clears when the network is back.'),
  w('audio_blocked', 'The browser will not play audio yet, so the ringtone is silent (calls and answered audio still work).', 'Show an "Enable sound" button whose click calls dialer.enableAudio().'),
  w('session_mismatch', 'A token refresh returned another session during a live call; the current one is kept until the call ends.', 'Nothing for the rep; log it.'),
  w('input_device_lost', 'The selected microphone disappeared while no call was active; the default one is used.', 'Show "microphone changed to default" until cleared.'),
  w('output_device_lost', 'The selected speaker disappeared while no call was active; the default one is used.', 'Show "speaker changed to default" until cleared.'),
  w('destroy_while_ringing', 'destroy() ran while a call rang, so this page can no longer answer it; other tabs and the dashboard keep ringing.', 'A developer error: create the Dialer once, at the app root.'),
] as const

/** A call warning's name. */
export type CallWarningName = (typeof CALL_WARNINGS)[number]['name']

/** A dialer warning's name. */
export type DialerWarningName = (typeof DIALER_WARNINGS)[number]['name']
