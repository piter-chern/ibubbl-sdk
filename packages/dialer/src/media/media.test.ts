import { describe, expect, test } from 'vitest'
import { FakeMediaDevices } from '../../test/fakes/fake-media.js'
import { FakeAudioRouting } from '../../test/fakes/fake-transport.js'
import { DisposalRegistry } from '../platform/disposables.js'
import { createAudioUnlock } from './audio-unlock.js'
import { createDeviceManager } from './devices.js'
import { probeMicrophone } from './mic-permission.js'
import { applyRingtone } from './ringtone.js'

describe('microphone probe', () => {
  test('granted: every probe track is stopped at once and left the registry', async () => {
    const md = new FakeMediaDevices()
    const registry = new DisposalRegistry()
    await expect(probeMicrophone(md, registry, 'dialer')).resolves.toEqual({ ok: true })
    expect(md.liveTracks()).toHaveLength(0)
    expect(registry.count()).toBe(0)
  })

  test.each([
    ['NotAllowedError', 'denied'], ['SecurityError', 'denied'], ['NotFoundError', 'not_found'], ['OverconstrainedError', 'not_found'],
    ['NotReadableError', 'in_use'], ['AbortError', 'in_use'], ['WeirdError', 'unknown'],
  ])('getUserMedia %s → microphone_unavailable (%s)', async (name, detail) => {
    const md = new FakeMediaDevices()
    md.deny = name
    await expect(probeMicrophone(md, new DisposalRegistry(), 'dialer')).resolves.toEqual({ ok: false, detail, name })
  })

  test('no mediaDevices (insecure page) → not_found', async () => {
    await expect(probeMicrophone(null, new DisposalRegistry(), 'dialer')).resolves.toMatchObject({ ok: false, detail: 'not_found' })
  })
})

describe('audio unlock', () => {
  test('playable means running, nothing else; unlock resumes and plays a silent element; never rejects', async () => {
    const routing = new FakeAudioRouting()
    let plays = 0
    const unlock = createAudioUnlock({ routing: () => routing, silentAudio: { play: () => { plays += 1; return Promise.reject(new Error('NotAllowedError')) } } })
    for (const s of ['suspended', 'interrupted', 'closed', 'unavailable'] as const) {
      routing.state = s
      expect(unlock.playable()).toBe(false)
    }
    routing.state = 'suspended'
    await expect(unlock.unlock()).resolves.toBeUndefined()
    expect(unlock.playable()).toBe(true)
    expect(plays).toBe(1)
    const none = createAudioUnlock({ routing: () => null, silentAudio: null })
    expect(none.state()).toBe('unavailable')
    await none.unlock()
    const throwing = createAudioUnlock({ routing: () => { throw new Error('x') }, silentAudio: { play: () => { throw new Error('y') } } })
    await expect(throwing.unlock()).resolves.toBeUndefined()
  })
})

describe('ringtone', () => {
  test('off only when asked, and only if the transport could', () => {
    const r = new FakeAudioRouting()
    expect(applyRingtone(r, true)).toBe(true)
    expect(applyRingtone(r, false)).toBe(false)
    expect(r.ringtone).toBe(false)
    r.setIncomingSound = () => false
    expect(applyRingtone(r, false)).toBe(true)
    r.setIncomingSound = () => { throw new Error('x') }
    expect(applyRingtone(r, false)).toBe(true)
  })
})

describe('devices', () => {
  test('lists, switches, and falls back when the selected devices vanish; failures keep the warning', async () => {
    const md = new FakeMediaDevices()
    const routing = new FakeAudioRouting()
    const registry = new DisposalRegistry()
    const seen: string[] = []
    const dm = createDeviceManager({ md, routing: () => routing, registry, onWarning: (w) => seen.push(`+${w}`), onWarningCleared: (w) => seen.push(`-${w}`) })
    const list = await dm.list()
    expect(list.inputs.map((d) => d.id)).toEqual(['default', 'mic-usb'])
    expect(list.outputSelectionSupported).toBe(true)
    await dm.setInput('mic-usb')
    await dm.setOutput('spk-bt')
    md.remove('spk-bt', 'audiooutput')
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
    expect(seen).toEqual(['+output_device_lost', '-output_device_lost'])
    routing.setInputDevice = () => Promise.reject(new Error('busy'))
    md.remove('mic-usb', 'audioinput')
    await new Promise((r) => setTimeout(r, 0))
    expect(seen.slice(-1)).toEqual(['+input_device_lost'])
    routing.input = 'default'
    await dm.check()
    expect(seen.slice(-1)).toEqual(['-input_device_lost'])
    routing.output = 'gone'
    routing.setOutputDevice = () => Promise.reject(new Error('x'))
    await dm.check()
    expect(seen.slice(-1)).toEqual(['+output_device_lost'])
    registry.disposeAll()
    expect(md.listenerCount()).toBe(0)
  })

  test('before start (no routing) / no mediaDevices', async () => {
    const dm = createDeviceManager({ md: null, routing: () => null, registry: new DisposalRegistry(), onWarning: () => {}, onWarningCleared: () => {} })
    await expect(dm.list()).resolves.toMatchObject({ inputs: [], selectedInput: null, outputSelectionSupported: false })
    await expect(dm.setInput('x')).rejects.toThrow()
    await expect(dm.setOutput('x')).rejects.toThrow()
    await dm.check()
    const r = new FakeAudioRouting()
    r.outputSupported = false
    const dm2 = createDeviceManager({ md: null, routing: () => r, registry: new DisposalRegistry(), onWarning: () => {}, onWarningCleared: () => {} })
    await expect(dm2.setOutput('x')).rejects.toThrow('unsupported')
  })
})
