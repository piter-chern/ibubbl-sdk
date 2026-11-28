// Input/output devices (plan §6A "Device hot-swap"): listing, switching, and
// falling back to the system default when the selected device disappears
// mid-call (Bluetooth off, USB unplugged). A lost device raises
// input_device_lost / output_device_lost; once the fallback is in place (or
// the device comes back) the warning is cleared. Output switching is
// flagged unsupported where the browser has no setSinkId (Safari): there
// the output warning is never raised.

import type { AudioRoutingPort } from '../transport/audio-routing.js'
import { DIALER_SCOPE } from '../platform/disposables.js'
import type { DisposalRegistry } from '../platform/disposables.js'
import type { MediaDeviceLike, MediaDevicesPort } from '../platform/ports.js'

/** An audio device. */
export type AudioDevice = { readonly id: string; readonly label: string }

/** The audio devices and which are selected. */
export type AudioDevices = {
  readonly inputs: readonly AudioDevice[]
  readonly outputs: readonly AudioDevice[]
  readonly selectedInput: string | null
  readonly selectedOutput: string | null
  readonly outputSelectionSupported: boolean
}

/** Device warnings. */
export type DeviceWarning = 'input_device_lost' | 'output_device_lost'

/** The device manager. */
export type DeviceManager = {
  list(): Promise<AudioDevices>
  setInput(id: string): Promise<void>
  setOutput(id: string): Promise<void>
  /** Re-checks the selected devices (also runs on every devicechange). */
  check(): Promise<void>
}

const isDefault = (id: string | null) => !id || id === 'default'

/** A device manager over the platform's mediaDevices and the transport's routing. */
export function createDeviceManager({ md, routing, registry, onWarning, onWarningCleared }: {
  md: MediaDevicesPort | null
  routing: () => AudioRoutingPort | null
  registry: DisposalRegistry
  onWarning: (warning: DeviceWarning) => void
  onWarningCleared: (warning: DeviceWarning) => void
}): DeviceManager {
  const active = new Set<DeviceWarning>()
  const enumerate = async (): Promise<MediaDeviceLike[]> => (md ? await md.enumerateDevices() : [])
  const toDevice = (d: MediaDeviceLike): AudioDevice => ({ id: d.deviceId, label: d.label })

  const raise = (w: DeviceWarning) => {
    if (active.has(w)) return
    active.add(w)
    onWarning(w)
  }
  const clear = (w: DeviceWarning) => {
    if (!active.delete(w)) return
    onWarningCleared(w)
  }

  const check = async () => {
    const r = routing()
    if (!r) return
    const all = await enumerate()
    const inputId = r.selectedInputDevice()
    if (!isDefault(inputId)) {
      if (!all.some((d) => d.kind === 'audioinput' && d.deviceId === inputId)) {
        raise('input_device_lost')
        try {
          await r.setInputDevice('default')
          clear('input_device_lost')
        } catch {
          // stays raised until a device works
        }
      }
    } else if (active.has('input_device_lost')) {
      clear('input_device_lost')
    }
    if (r.isOutputSelectionSupported()) {
      const outputId = r.selectedOutputDevice()
      if (!isDefault(outputId) && !all.some((d) => d.kind === 'audiooutput' && d.deviceId === outputId)) {
        raise('output_device_lost')
        try {
          await r.setOutputDevice('default')
          clear('output_device_lost')
        } catch {
          // stays raised
        }
      }
    }
  }

  if (md) {
    const off = md.onDeviceChange(() => {
      void check().catch(() => {})
    })
    registry.add(DIALER_SCOPE, 'listener', off)
  }

  return {
    async list() {
      const all = await enumerate()
      const r = routing()
      return {
        inputs: all.filter((d) => d.kind === 'audioinput').map(toDevice),
        outputs: all.filter((d) => d.kind === 'audiooutput').map(toDevice),
        selectedInput: r?.selectedInputDevice() ?? null,
        selectedOutput: r?.selectedOutputDevice() ?? null,
        outputSelectionSupported: r?.isOutputSelectionSupported() ?? false,
      }
    },
    async setInput(id) {
      const r = routing()
      if (!r) throw new Error('not_started')
      await r.setInputDevice(id)
    },
    async setOutput(id) {
      const r = routing()
      if (!r) throw new Error('not_started')
      if (!r.isOutputSelectionSupported()) throw new Error('unsupported')
      await r.setOutputDevice(id)
    },
    check,
  }
}
