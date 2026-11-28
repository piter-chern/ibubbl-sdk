// The "browser" export of @ibubbl/dialer-server: bundlers that build for the
// browser pick this file instead of the real entry, and it fails loudly. The
// server helpers use your iBubbl API key, which must never reach a browser.

/** Thrown at import time when a browser bundle picks up @ibubbl/dialer-server. */
export const SERVER_ONLY_MESSAGE = '@ibubbl/dialer-server is server-only: it uses your API key'

throw new Error(SERVER_ONLY_MESSAGE)
