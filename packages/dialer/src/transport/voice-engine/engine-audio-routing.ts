// AudioRoutingPort over the voice SDK: its shared AudioContext
// (Device.audioContext, which the ringtone plays through and which the SDK
// never resumes itself — lab L6) and the Device's AudioHelper.
//
// Device.audioContext is a static getter over Device._audioContext, which
// 2.18.3 creates only in `new Device()` (device.js _getOrCreateAudioContext).
// The Device is built after the token arrives, outside the click, so the
// click creates the context itself through that private static (pinned by a
// tripwire) and resumes it at once.

import type { AudioContextStateName, AudioRoutingPort } from '../audio-routing.js'
import type { EngineDeviceLike, EngineSdkLike } from './engine-call.js'

const STATES: ReadonlySet<string> = new Set(['running', 'suspended', 'interrupted', 'closed'])

/** The routing for one SDK and its (current) Device. */
export function createEngineAudioRouting(sdk: EngineSdkLike, device: () => EngineDeviceLike | null): AudioRoutingPort {
  const context = () => {
    try {
      return sdk.Device.audioContext ?? null
    } catch {
      return null
    }
  }
  const createContext = () => {
    try {
      return sdk.Device._getOrCreateAudioContext?.() ?? context()
    } catch {
      return context()
    }
  }
  const helper = () => device()?.audio ?? null
  return {
    audioContextState(): AudioContextStateName {
      const state = context()?.state
      return typeof state === 'string' && STATES.has(state) ? (state as AudioContextStateName) : 'unavailable'
    },
    onAudioContextStateChange(listener) {
      const ctx = context()
      if (!ctx || typeof ctx.addEventListener !== 'function') return () => {}
      const fn = () => {
        const state = ctx.state
        listener(typeof state === 'string' && STATES.has(state) ? (state as AudioContextStateName) : 'unavailable')
      }
      ctx.addEventListener('statechange', fn)
      return () => ctx.removeEventListener('statechange', fn)
    },
    async resumeAudioContext() {
      // Synchronous part first (inside the click): create the shared context, then resume() it.
      const ctx = createContext()
      if (ctx && typeof ctx.resume === 'function') await ctx.resume()
    },
    setIncomingSound(enabled) {
      const h = helper()
      if (!h) return false
      h.incoming(enabled)
      return true
    },
    isOutputSelectionSupported: () => helper()?.isOutputSelectionSupported === true,
    async setInputDevice(deviceId) {
      const h = helper()
      if (!h) throw new Error('no device')
      await h.setInputDevice(deviceId)
    },
    async setOutputDevice(deviceId) {
      const h = helper()
      if (!h) throw new Error('no device')
      await h.speakerDevices.set(deviceId)
    },
    selectedInputDevice: () => helper()?.inputDevice?.deviceId ?? null,
    selectedOutputDevice: () => {
      const h = helper()
      if (!h) return null
      for (const d of h.speakerDevices.get()) return d.deviceId
      return null
    },
  }
}
