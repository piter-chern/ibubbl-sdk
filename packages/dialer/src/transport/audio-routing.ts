// AudioRoutingPort: how the media layer drives the voice transport's audio
// (its AudioContext, ringtone and devices) without knowing the vendor.

/** An AudioContext's state; 'unavailable' before the voice transport loaded. */
export type AudioContextStateName = 'running' | 'suspended' | 'interrupted' | 'closed' | 'unavailable'

/** The voice transport's audio, as the media layer sees it. */
export interface AudioRoutingPort {
  audioContextState(): AudioContextStateName
  /** Calls back on every AudioContext state change. */
  onAudioContextStateChange(listener: (state: AudioContextStateName) => void): () => void
  /** Creates the shared AudioContext if it doesn't exist yet, then resume(): call it inside a click
   *  (both happen synchronously, before the returned promise). */
  resumeAudioContext(): Promise<void>
  /** Turns the incoming-call ringtone on or off; false when it could not. */
  setIncomingSound(enabled: boolean): boolean
  /** Whether output devices can be chosen (setSinkId; Safari can't). */
  isOutputSelectionSupported(): boolean
  /** Uses this microphone ('default' = the system default). */
  setInputDevice(deviceId: string): Promise<void>
  /** Plays calls on this output device ('default' = the system default). */
  setOutputDevice(deviceId: string): Promise<void>
  selectedInputDevice(): string | null
  selectedOutputDevice(): string | null
}
