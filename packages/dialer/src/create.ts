// createEngine(options): builds the platform, the log, the backend client
// and the engine, and loads the voice engine adapter lazily — the only dynamic
// import('./transport/voice-engine/…') in the package, so no bundle loads the voice
// SDK before a dialer is created in a browser. Imported by api/dialer.ts;
// never imports api/.

import { createHttp } from './backend/http.js'
import type { TokenProvider } from './backend/types.js'
import { createEngineCore } from './engine/engine.js'
import type { Engine, EngineOptions } from './engine/engine.js'
import { createLog } from './log/logger.js'
import type { LogLevelName, SdkLogger } from './log/logger.js'
import { browserPlatform } from './platform/browser.js'
import { DisposalRegistry } from './platform/disposables.js'
import type { Platform } from './platform/ports.js'
import type { VoiceTransport } from './transport/voice-transport.js'

/** The default iBubbl API. */
export const DEFAULT_API_BASE_URL = 'https://api.ibubbl.com'

/** What the Dialer hands createEngine (validated by the API layer). */
export type CreateEngineOptions = {
  readonly tokenProvider: TokenProvider
  readonly apiBaseUrl: string
  readonly logger: SdkLogger | undefined
  readonly logLevel: LogLevelName
  readonly storage: 'session' | 'none'
  readonly engine: EngineOptions
  /** Test seams: a fake platform and a fake voice transport. */
  readonly platform?: Platform | undefined
  readonly transport?: (() => Promise<VoiceTransport>) | undefined
  readonly registry?: DisposalRegistry | undefined
}

/** Builds the engine for a Dialer. */
export function createEngine(options: CreateEngineOptions): Engine {
  const base = options.platform ?? browserPlatform()
  const platform: Platform = options.storage === 'none' ? { ...base, storage: null } : base
  const registry = options.registry ?? new DisposalRegistry()
  const log = createLog({ logger: options.logger, level: options.logLevel })
  const http = createHttp({ baseUrl: options.apiBaseUrl, fetch: platform.fetch, scheduler: platform.scheduler, clock: platform.clock, log })
  const loadTransport = options.transport ?? (async (): Promise<VoiceTransport> => {
    const { createVoiceEngineTransport } = await import('./transport/voice-engine/engine-transport.js')
    return createVoiceEngineTransport({ log, registry })
  })
  return createEngineCore({ platform, registry, log, http, tokenProvider: options.tokenProvider, loadTransport, options: options.engine })
}
