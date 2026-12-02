// VoiceEngineTransport: the VoiceTransport over @twilio/voice-sdk (pinned
// 2.18.3). The SDK is imported lazily (a dynamic import, so the built
// entries never load it statically) and the Device is created on the first
// register(). Device options: logLevel 'warn' (at debug the SDK logs the
// token), tokenRefreshMs 60 s (a safety net under our own 50% refresh),
// closeProtection for an answered call, precise SIP codes (busy closes as
// busy), and the #475 30 s signalling hold. No `edge` option in v1.

import { createLogForwarder, installLoglevelForwarding, scrubText } from '@ibubbl/dialer-protocol'
import type { Log } from '../../log/logger.js'
import type { DisposalRegistry } from '../../platform/disposables.js'
import type { TransportDeviceEvent, VoiceCallHandle, VoiceDeviceOptions, VoiceTransport } from '../voice-transport.js'
import type { AudioRoutingPort } from '../audio-routing.js'
import { createEngineAudioRouting } from './engine-audio-routing.js'
import { codeOf, EngineCallHandle } from './engine-call.js'
import type { EngineCallLike, EngineDeviceLike, EngineSdkLike } from './engine-call.js'
import { mapEngineError, TOKEN_DEAD_CODES } from './engine-errors.js'
import { resendPresence } from './engine-internals.js'
import { rewriteEngineLine } from './engine-log.js'

/**
 * #475: an answered call survives a signalling outage this long (the SDK caps it at 30 s).
 *
 * Lab F6: the same hold keeps a ring alive when a ringing tab reloads, closes or destroy()s. The SDK
 * holds that tab's leg for this long, so the other tabs and the dashboard keep ringing and the caller
 * is not sent to voicemail early. With 0 (the SDK's default) such a tab ends the shared ring for
 * everyone at once and sends the caller to voicemail. Do not lower it (pinned in engine.test.ts).
 *
 * The hold outlasts the ring only while the inbound <Dial timeout> is at most 30 s (it is 30:
 * imessage-platform-backend app/routers/calls.py:694,707). The SDK caps reconnectTimeout at 30 s,
 * so a longer ring would again end for everyone when a ringing tab drops.
 */
export const CALL_SIGNALING_HOLD_MS = 30_000
/** The prompt the SDK shows when leaving the page during an answered call. */
export const CLOSE_PROTECTION_MESSAGE = 'A call is in progress. Leaving this page will end it.'

// The cast reaches Device._getOrCreateAudioContext, private in 2.18.3's types (pinned by a tripwire).
const loadRealSdk = async (): Promise<EngineSdkLike> => (await import('@twilio/voice-sdk')) as unknown as EngineSdkLike

/** The Device options the adapter passes (pinned by a test). */
export function deviceOptions(opts: VoiceDeviceOptions, version: string): Record<string, unknown> {
  return {
    logLevel: 'warn',
    tokenRefreshMs: 60_000,
    closeProtection: opts.closeProtection ? CLOSE_PROTECTION_MESSAGE : false,
    appName: 'ibubbl-sdk',
    appVersion: version,
    enableImprovedSignalingErrorPrecision: true,
    maxCallSignalingTimeoutMs: CALL_SIGNALING_HOLD_MS,
  }
}

/** Builds the voice engine transport (loads the SDK first). */
export async function createVoiceEngineTransport({ log, registry, loadSdk = loadRealSdk, now = () => Date.now() }: {
  log: Log
  registry: DisposalRegistry
  loadSdk?: () => Promise<EngineSdkLike>
  now?: () => number
}): Promise<VoiceTransport> {
  const sdk = await loadSdk()
  return new VoiceEngineTransport(sdk, log, registry, now)
}

type Listener = (...args: unknown[]) => void

/** The voice engine transport. */
export class VoiceEngineTransport implements VoiceTransport {
  readonly audio: AudioRoutingPort
  readonly #sdk: EngineSdkLike
  readonly #log: Log
  readonly #now: () => number
  #device: EngineDeviceLike | null = null
  readonly #listeners = new Set<(event: TransportDeviceEvent) => void>()
  #detach: (() => void)[] = []
  #forwarding = false
  /** SDK Call → its handle, so a call-scoped Device error reaches the right call. */
  readonly #handles = new WeakMap<object, EngineCallHandle>()

  constructor(sdk: EngineSdkLike, log: Log, _registry: DisposalRegistry, now: () => number) {
    this.#sdk = sdk
    this.#log = log
    this.#now = now
    this.audio = createEngineAudioRouting(sdk, () => this.#device)
  }

  #emit(event: TransportDeviceEvent) {
    for (const l of [...this.#listeners]) {
      try {
        l(event)
      } catch {
        // never throw inside the SDK's emit
      }
    }
  }

  #create(token: string, opts: VoiceDeviceOptions): EngineDeviceLike {
    if (opts.debugLog && !this.#forwarding) {
      const forwarder = createLogForwarder({
        post: (m) => this.#emit({ type: 'log', level: m.level, line: m.message }),
        now: this.#now,
        // The SDK's own words out first (prefix, hosts, error numbers), then the secrets.
        scrub: (text) => scrubText(rewriteEngineLine(text)),
      })
      this.#forwarding = installLoglevelForwarding(this.#sdk.Logger, forwarder.forward)
    }
    const device = new this.#sdk.Device(token, deviceOptions(opts, 'ibubbl-sdk'))
    const on = (event: string, fn: Listener) => {
      device.on(event, fn)
      this.#detach.push(() => device.removeListener(event, fn))
    }
    on('registering', () => this.#emit({ type: 'registering' }))
    on('registered', () => this.#emit({ type: 'registered' }))
    on('unregistered', () => this.#emit({ type: 'unregistered' }))
    on('tokenWillExpire', () => this.#emit({ type: 'tokenWillExpire' }))
    on('error', (err, call) => {
      const code = (err as { code?: unknown } | null)?.code
      if (typeof code === 'number' && TOKEN_DEAD_CODES.has(code)) {
        this.#emit({ type: 'tokenRejected' })
        return
      }
      // A signalling error for one call (device.js _onSignalingError passes the call): that call's error.
      const handle = call && typeof call === 'object' ? this.#handles.get(call) : undefined
      if (handle) {
        handle.deviceError(typeof code === 'number' ? code : null)
        return
      }
      this.#log.debug('transport.event', { event: 'device-error', code: mapEngineError(typeof code === 'number' ? code : null) })
      this.#emit({ type: 'deviceError', code: mapEngineError(typeof code === 'number' ? code : null) })
    })
    on('incoming', (call) => {
      const handle = EngineCallHandle.incoming(call as EngineCallLike, this.#log)
      this.#handles.set(call as object, handle)
      this.#emit({ type: 'incoming', call: handle })
    })
    return device
  }

  /** Rejects with the dialer's own wording and code, never the SDK's error: the
   *  engine logs what this throws (engine.ts 'transport.register'), and the SDK's
   *  text names the provider and its error number (e.g. a Device that can't find
   *  WebRTC, or a refused token). */
  async register(token: string, opts: VoiceDeviceOptions): Promise<void> {
    try {
      await this.#register(token, opts)
    } catch (err) {
      // No `cause` on purpose: it would carry the SDK's own error (provider name and number) past the adapter.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(`voice registration failed: ${mapEngineError(codeOf(err))}`)
    }
  }

  async #register(token: string, opts: VoiceDeviceOptions): Promise<void> {
    if (!this.#device) {
      this.#device = this.#create(token, opts)
      this.#emit({ type: 'deviceCreated' })
    } else {
      this.#device.updateToken(token)
    }
    // register() throws InvalidStateError unless the Device is unregistered (device.js register).
    if (this.#device.state === 'unregistered') {
      await this.#device.register()
      return
    }
    // Already registered by the Device's own account (e.g. a tab woken after its token lapsed, live test F5):
    // the new token went out with updateToken() ('listen'), and the Device re-sends its presence on its own
    // timer, so say so; without it the dialer would wait for a 'registered' the Device never emits again.
    // (Never destroy-and-recreate here: that drops a ring arriving now and the chosen devices.)
    if (this.#device.state === 'registered') queueMicrotask(() => this.#emit({ type: 'registered' }))
    // Still registering: an earlier register's 'ready' never came (live re-check on 0.2.1: after a blip
    // during a call the Device waited 30 s for its own re-send). Send the presence again now; the
    // 'registered' that answers it reaches the dialer as usual.
    else if (resendPresence(this.#device)) this.#log.debug('transport.event', { event: 'presence-resent' })
  }

  unregister(): void {
    const device = this.#device
    // unregister() throws unless registered (device.js unregister); an active call is unaffected.
    if (!device || device.state !== 'registered') return
    // The mapped code, never the SDK's error (its text names the provider and its number).
    device.unregister().catch((err: unknown) => this.#log.warn('transport.event', { event: 'unregister-failed', code: mapEngineError(codeOf(err)) }))
  }

  updateToken(token: string): void {
    try {
      this.#device?.updateToken(token)
    } catch (err) {
      this.#log.warn('transport.event', { event: 'update-token-failed', code: mapEngineError(codeOf(err)) })
    }
  }

  connect(params: { attemptId: string; to: string }): VoiceCallHandle {
    const device = this.#device
    if (!device) return EngineCallHandle.outgoing(Promise.reject(new Error('no device')), params.to, this.#log)
    const pending = device.connect({ params: { ibAttempt: params.attemptId, To: params.to } })
    void pending.then((call) => {
      this.#handles.set(call, handle)
    }, () => {})
    const handle = EngineCallHandle.outgoing(pending, params.to, this.#log)
    return handle
  }

  destroy(): void {
    const device = this.#device
    this.#device = null
    for (const off of this.#detach.splice(0)) {
      try {
        off()
      } catch {
        // gone
      }
    }
    try {
      device?.destroy()
    } catch {
      // already destroyed
    }
  }

  on(listener: (event: TransportDeviceEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }
}
