// The page's tokenProvider: it asks YOUR server (examples/node-token-server),
// which mints with the API key. The key never reaches the browser.

import type { TokenRequest, TokenResponse } from '@ibubbl/dialer'

type ErrorBody = { error?: { code?: string; message?: string } } | null

/**
 * Gets a dialer token. Pass `sessionId` through: the server sends it back to
 * iBubbl so the session (and its call limits) is reused.
 */
export async function tokenProvider({ sessionId }: TokenRequest): Promise<TokenResponse> {
  const res = await fetch('/api/ibubbl-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  })
  const body: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const e = (body as ErrorBody)?.error
    // Keeping iBubbl's code tells the SDK whether retrying can help
    // (rate_limited: yes; dialer_not_enabled: no).
    throw Object.assign(new Error(e?.message ?? `The token server answered ${res.status}.`), { code: e?.code })
  }
  return body as TokenResponse // the SDK checks its shape
}
