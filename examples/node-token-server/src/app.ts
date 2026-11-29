// The endpoint behind the page's tokenProvider: POST /api/ibubbl-token.
//
// The page sends { sessionId } (null on a fresh start). This server decides
// who the user is (here: a fixed demo user; in your app, your login
// session), mints a dialer token with the API key through
// @ibubbl/dialer-server, and returns what iBubbl answered, unchanged. The
// API key never leaves this process: it is not in any response, header or
// log line.

import express from 'express'
import type { Express, NextFunction, Request, Response } from 'express'
import { IbubblApiError, mintToken } from '@ibubbl/dialer-server'
import type { FetchFunction, MintTokenRequest, MintTokenResponse } from '@ibubbl/dialer-server'
import type { Config } from './config.js'

/** Test seams. */
export type AppDeps = {
  /** The fetch mintToken uses (default: Node's). */
  readonly fetch?: FetchFunction
  /** Where server-side errors are logged (default: console.error). */
  readonly logError?: (message: string) => void
}

/** A session id as iBubbl issues them; anything else from the page is refused. */
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/

/** The body the page's tokenProvider posts. */
type TokenBody = { sessionId?: unknown }

/** Builds the Express app. */
export function createApp(config: Config, deps: AppDeps = {}): Express {
  const logError = deps.logError ?? ((m: string) => console.error(m))
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '4kb' }))

  const mint = (sessionId: string | null): Promise<MintTokenResponse> => {
    const request: MintTokenRequest = {
      line_ids: [...config.lineIds],
      ...(config.defaultLineId ? { default_line_id: config.defaultLineId } : {}),
      // Opaque: iBubbl shows it in /v1/calls, webhooks and the event feed. Never an email.
      external_user_id: config.userId,
      allowed_origins: [...config.allowedOrigins],
      inbound: config.inbound,
      // Pass the page's session back: the session (and its call limits) is reused.
      ...(sessionId ? { session_id: sessionId } : {}),
    }
    return mintToken(request, {
      apiKey: config.apiKey,
      ...(config.apiBaseUrl ? { apiBaseUrl: config.apiBaseUrl } : {}),
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    })
  }

  app.post('/api/ibubbl-token', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store')

    // Only your own page may ask for a token (a browser always sends Origin on a POST).
    const origin = req.get('origin')
    if (origin !== undefined && !config.allowedOrigins.includes(origin)) {
      res.status(403).json({ error: { code: 'origin_not_allowed', message: 'This origin may not request dialer tokens.' } })
      return
    }

    const body = (req.body ?? {}) as TokenBody
    const sessionId = body.sessionId ?? null
    if (sessionId !== null && (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId))) {
      res.status(400).json({ error: { code: 'validation_error', message: 'sessionId must be a dialer session id or null.' } })
      return
    }

    // ...here your app checks its own login and finds the user (config.userId in this example).

    try {
      let token: MintTokenResponse
      try {
        token = await mint(sessionId)
      } catch (err) {
        // The session can't be reused (409 session_ended, or session_mismatch: the lines, origins
        // or user changed): start a new one.
        if (sessionId && err instanceof IbubblApiError && (err.code === 'session_mismatch' || err.code === 'session_ended')) token = await mint(null)
        else throw err
      }
      res.json(token)
    } catch (err) {
      if (err instanceof IbubblApiError) {
        // The backend's code and message are safe to show; IbubblApiError never carries the API key.
        logError(`mint failed: ${err.status} ${err.code} request_id=${err.requestId ?? '-'}`)
        if (err.retryAfterSeconds !== null) res.set('Retry-After', String(err.retryAfterSeconds))
        res.status(err.status >= 400 ? err.status : 502).json({
          error: { code: err.code, message: err.message, retryable: err.retryable, retry_after_seconds: err.retryAfterSeconds },
        })
        return
      }
      logError(`mint failed: ${err instanceof Error ? err.name : 'unknown error'}`)
      res.status(500).json({ error: { code: 'unknown_error', message: 'The token server failed.' } })
    }
  })

  // Malformed JSON and other request errors: a short JSON answer, never a stack trace.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = typeof (err as { status?: unknown }).status === 'number' ? (err as { status: number }).status : 500
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: { code: status < 500 ? 'validation_error' : 'unknown_error', message: 'Bad request.' } })
  })

  return app
}
