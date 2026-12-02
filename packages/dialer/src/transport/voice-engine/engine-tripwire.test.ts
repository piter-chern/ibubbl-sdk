// Tripwires: the adapter relies on the pinned @twilio/voice-sdk 2.18.3 —
// its version, its private internals (#479), its pagehide handling (#473),
// its 30 s hold cap (#475) and its error codes. Any SDK bump turns these red
// until someone re-checks every use.

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { ENGINE_ERROR_TABLE } from './engine-errors.js'
import { PINNED_VOICE_SDK_VERSION } from './engine-internals.js'
import { CALL_WARNINGS } from '../../api/warnings.js'

const require = createRequire(import.meta.url)
// The package's exports map hides package.json: walk up from its main entry.
let root = dirname(require.resolve('@twilio/voice-sdk'))
while (!existsSync(join(root, 'package.json')) || !root.endsWith('voice-sdk')) root = dirname(root)
const sdk = (p: string) => readFileSync(join(root, p), 'utf8')

describe('tripwire: @twilio/voice-sdk', () => {
  test('is exactly 2.18.3, pinned exact in package.json', () => {
    expect(JSON.parse(sdk('package.json')).version).toBe(PINNED_VOICE_SDK_VERSION)
    const own = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { dependencies: Record<string, string> }
    expect(own.dependencies['@twilio/voice-sdk']).toBe('2.18.3')
  })

  test('#479: still leaves a silently closed call\'s media open (the release is still needed)', () => {
    const callJs = sdk('esm/twilio/call.js')
    const start = callJs.indexOf('this._onTransportClose = () => {')
    expect(start, '_onTransportClose moved').toBeGreaterThan(-1)
    const body = callJs.slice(start, callJs.indexOf('};', start))
    expect(body).toContain('this._status = Call.State.Closed;')
    expect(body).not.toContain('_mediaHandler.close()')
    expect(callJs).toContain('this._mediaReconnectBackoff = new Backoff(')
    expect(callJs).toContain("this._mediaReconnectBackoff.on('ready', () => this._mediaHandler.iceRestart());")
    const pc = sdk('esm/twilio/rtc/peerconnection.js')
    const close = pc.slice(pc.indexOf('PeerConnection.prototype.close = function'), pc.indexOf('PeerConnection.prototype.reject'))
    expect(/this\.status = 'closed';\s*this\.onclose\(\);/.test(close)).toBe(true)
  })

  test('#473: the Device adds its own pagehide → destroy() in its constructor, and destroy() rejects ringing calls', () => {
    const deviceJs = sdk('esm/twilio/device.js')
    expect(deviceJs).toContain("window.addEventListener('pagehide', this._boundDestroy);")
    const destroy = deviceJs.slice(deviceJs.indexOf('    destroy() {'), deviceJs.indexOf('    disconnectAll() {'))
    expect(destroy).toContain('call.reject()')
  })

  test('L2/L9: ignore() closes the call locally and sends nothing to the SDK', () => {
    const callJs = sdk('esm/twilio/call.js')
    const start = callJs.indexOf('    ignore() {')
    const body = callJs.slice(start, callJs.indexOf('\n    }\n', start))
    expect(body).toContain('this._status = Call.State.Closed;')
    expect(body).not.toMatch(/_pstream|hangup|reject\(/)
  })

  test('review 1: Device.audioContext only reads _audioContext; _getOrCreateAudioContext creates it and the constructor calls it', () => {
    const deviceJs = sdk('esm/twilio/device.js')
    expect(deviceJs).toMatch(/static get audioContext\(\) \{\s*return Device\._audioContext;\s*\}/)
    expect(deviceJs).toContain('static _getOrCreateAudioContext() {')
    const ctor = deviceJs.slice(deviceJs.indexOf('    constructor(token, options = {}) {'), deviceJs.indexOf('    get audio() {'))
    expect(ctor).toContain('Device._getOrCreateAudioContext();')
  })

  test('re-check 0.2.1: _sendPresence(true) re-sends the registration and restarts the 30 s timer; register() throws unless unregistered; ready → Registered', () => {
    const deviceJs = sdk('esm/twilio/device.js')
    expect(deviceJs).toContain('const REGISTRATION_INTERVAL = 30000;')
    const send = deviceJs.slice(deviceJs.indexOf('    _sendPresence(presence) {'), deviceJs.indexOf('    _setState('))
    expect(send, '_sendPresence moved').toContain('const stream = yield this._streamConnectedPromise;')
    expect(send).toContain('stream.register({ audio: presence });')
    expect(send).toContain('this._startRegistrationTimer();')
    const timer = deviceJs.slice(deviceJs.indexOf('    _startRegistrationTimer() {'), deviceJs.indexOf('    _stopRegistrationTimer() {'))
    expect(timer).toContain('this._sendPresence(true);')
    expect(timer).toContain('REGISTRATION_INTERVAL')
    const register = deviceJs.slice(deviceJs.indexOf('    register() {'), deviceJs.indexOf('    get state() {'))
    expect(register).toContain('if (this.state !== Device.State.Unregistered) {')
    expect(register).toContain('this._setState(Device.State.Registering);')
    expect(register).toContain('yield this._sendPresence(true);')
    expect(deviceJs).toMatch(/this\._onSignalingReady = \(\) => \{\s*this\._log\.info\('Stream is ready'\);\s*this\._setState\(Device\.State\.Registered\);/)
  })

  test('review 4: a getUserMedia failure disconnects BEFORE emitting its error', () => {
    const callJs = sdk('esm/twilio/call.js')
    const at = callJs.indexOf('twilioError = new UserMediaErrors.AcquisitionFailedError();')
    const tail = callJs.slice(at, callJs.indexOf('\n        });', at))
    expect(tail.indexOf('this._disconnect();')).toBeGreaterThan(-1)
    expect(tail.indexOf('this._disconnect();')).toBeLessThan(tail.indexOf("this.emit('error', twilioError);"))
  })

  test('review 5: connect() ignores every ringing call silently', () => {
    expect(sdk('esm/twilio/device.js')).toContain('this._calls.splice(0).forEach(call => call.ignore());')
  })

  test('review 7: closing a call\'s media plays the disconnect sound unless it was cancelled or rejected', () => {
    const callJs = sdk('esm/twilio/call.js')
    const at = callJs.indexOf('this._mediaHandler.onclose = () => {')
    const onclose = callJs.slice(at, at + 700)
    expect(onclose).toContain('this._soundcache.get(Device.SoundName.Disconnect).play();')
    expect(onclose).toContain('!this._isCancelled && !this._isRejected')
  })

  test('review 8 / 9: register() refuses unless unregistered; signalling errors are emitted with their call', () => {
    const deviceJs = sdk('esm/twilio/device.js')
    expect(deviceJs).toContain('Attempt to register when device is in state')
    expect(deviceJs).toContain('Attempt to unregister when device is in state')
    expect(deviceJs).toContain('this.emit(Device.EventName.Error, twilioError, call);')
  })

  test('F11: every voice-engine call warning in CALL_WARNINGS is one 2.18.3 can raise', () => {
    const callJs = sdk('esm/twilio/call.js')
    const monitor = sdk('esm/twilio/statsMonitor.js')
    const sdkOwn = new Set(['no_audio', 'input_device_lost', 'output_device_lost'])
    for (const w of CALL_WARNINGS) {
      if (sdkOwn.has(w.name)) continue
      if (w.name === 'ice-connectivity-lost') {
        expect(callJs).toContain("this.emit('warning', 'ice-connectivity-lost');")
        continue
      }
      const m = /^(high|low|constant)-(.+)$/.exec(w.name)
      expect(m, w.name).not.toBeNull()
      expect(callJs, w.name).toContain(`'${m?.[1] ?? ''}-'`)
      expect(callJs, w.name).toContain(`'${m?.[2] ?? ''}'`)
    }
    // constant-audio-output-level is raised internally but never emitted to the app (call.js), so it isn't listed.
    expect(callJs).toContain("if (warningName !== 'constant-audio-output-level') {")
    expect(monitor).toContain('audioInputLevel: { minStandardDeviation')
  })

  test('#475: the SDK caps the signalling hold at 30 s, our hold fits', () => {
    const pstream = sdk('esm/twilio/pstream.js')
    const cap = Number(/const MAX_RECONNECT_TIMEOUT_ALLOWED = (\d+);/.exec(pstream)?.[1])
    expect(cap).toBe(30)
  })

  test('bfcache: 2.18.3 has no pageshow / persisted handling (the engine restarts the Device itself)', () => {
    const deviceJs = sdk('esm/twilio/device.js')
    expect(deviceJs).not.toContain('pageshow')
    expect(deviceJs).not.toContain('persisted')
  })

  test('the ringtone plays through Device.audioContext and the SDK never resumes it (lab L6)', () => {
    const all = ['esm/twilio/device.js', 'esm/twilio/sound.js', 'esm/twilio/audiohelper.js'].map(sdk).join('\n')
    expect(all).not.toMatch(/\.resume\(\)/)
  })

  test('every SDK code in the error table is defined in the installed SDK; 31208 and 53002 are not', () => {
    const generated = sdk('esm/twilio/errors/generated.js')
    const defined = new Set([...generated.matchAll(/this\.code = (\d+);/g)].map((m) => Number(m[1])))
    for (const row of ENGINE_ERROR_TABLE) for (const c of row.codes) expect(defined.has(c), String(c)).toBe(true)
    expect(defined.has(31208)).toBe(false)
    expect(defined.has(53002)).toBe(false)
  })
})
