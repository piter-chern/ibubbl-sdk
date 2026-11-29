// The example's settings, read from the environment (see .env.example).
// The API key is read here and handed only to @ibubbl/dialer-server.

/** Validated settings. */
export type Config = {
  /** Your iBubbl API key. Server only: never sent to the page. */
  readonly apiKey: string
  /** The iBubbl API, when not https://api.ibubbl.com. */
  readonly apiBaseUrl: string | null
  /** The lines the browser may call from. */
  readonly lineIds: readonly string[]
  /** One of lineIds, or null to let iBubbl use the first. */
  readonly defaultLineId: string | null
  /** The origins the page is served from. */
  readonly allowedOrigins: readonly string[]
  /** The demo user's opaque id (a real server takes it from its login session). */
  readonly userId: string
  /** Ring the browser for inbound calls. */
  readonly inbound: boolean
  /** The port to listen on (127.0.0.1 only). */
  readonly port: number
}

const list = (value: string | undefined): string[] =>
  (value ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '')

/** Reads and checks the settings; throws an Error naming the bad variable. */
export function readConfig(env: Record<string, string | undefined>): Config {
  const apiKey = env['IBUBBL_API_KEY']?.trim() ?? ''
  if (!apiKey) throw new Error('IBUBBL_API_KEY is not set (copy .env.example to .env).')

  const lineIds = list(env['IBUBBL_LINE_IDS'])
  if (lineIds.length === 0) throw new Error('IBUBBL_LINE_IDS needs at least one line id.')

  const defaultLineId = env['IBUBBL_DEFAULT_LINE_ID']?.trim() || null
  if (defaultLineId && !lineIds.includes(defaultLineId)) throw new Error('IBUBBL_DEFAULT_LINE_ID must be one of IBUBBL_LINE_IDS.')

  const allowedOrigins = list(env['ALLOWED_ORIGINS'] ?? 'http://localhost:5173,http://localhost:5174')
  for (const origin of allowedOrigins) {
    let url: URL
    try {
      url = new URL(origin)
    } catch {
      throw new Error(`ALLOWED_ORIGINS: ${origin} is not an origin.`)
    }
    if (url.origin !== origin) throw new Error(`ALLOWED_ORIGINS: write ${url.origin}, without a path or a trailing slash.`)
  }
  if (allowedOrigins.length === 0) throw new Error('ALLOWED_ORIGINS needs at least one origin.')

  const userId = env['EXAMPLE_USER_ID']?.trim() || 'example-user-1'
  if (userId.includes('@')) throw new Error('EXAMPLE_USER_ID must be an opaque id, not an email.')

  const inboundRaw = (env['INBOUND'] ?? 'true').trim().toLowerCase()
  if (inboundRaw !== 'true' && inboundRaw !== 'false') throw new Error('INBOUND must be true or false.')

  const port = Number(env['PORT'] ?? 8787)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a port number.')

  return {
    apiKey,
    apiBaseUrl: env['IBUBBL_API_BASE_URL']?.trim() || null,
    lineIds,
    defaultLineId,
    allowedOrigins,
    userId,
    inbound: inboundRaw === 'true',
    port,
  }
}
