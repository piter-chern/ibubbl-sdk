// The microphone probe: ask for the mic once (inside start()'s click), map
// a refusal to microphone_unavailable + detail (plan §6A error table), and
// stop every track at once — the voice transport opens its own stream per
// call. Every track is registered so teardown can prove it stopped.

import { microphoneDetail } from '@ibubbl/dialer-protocol'
import type { MicrophoneDetail } from '@ibubbl/dialer-protocol'
import type { DisposalRegistry } from '../platform/disposables.js'
import type { MediaDevicesPort } from '../platform/ports.js'

/** The probe's outcome. */
export type MicProbeResult = { readonly ok: true } | { readonly ok: false; readonly detail: MicrophoneDetail; readonly name: string | null }

/** Asks for the microphone and releases it straight away. */
export async function probeMicrophone(md: MediaDevicesPort | null, registry: DisposalRegistry, scope: string): Promise<MicProbeResult> {
  if (!md) return { ok: false, detail: 'not_found', name: null }
  try {
    const stream = await md.getUserMedia({ audio: true })
    for (const track of stream.getTracks()) {
      const release = registry.add(scope, 'track', () => track.stop())
      release()
    }
    return { ok: true }
  } catch (err) {
    const name = (err as { name?: unknown } | null)?.name
    const n = typeof name === 'string' ? name : null
    return { ok: false, detail: microphoneDetail(n), name: n }
  }
}
