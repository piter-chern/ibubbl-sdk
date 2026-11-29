// npm run feed: prints the account's call events from the ordered event feed
// (GET /v1/event-feed), keeping its cursor in .feed-cursor. Stop with Ctrl-C.
//
// Events usually appear within seconds of the call ending, and can lag
// longer behind a slow write on iBubbl's side. The feed delivers at least
// once (a crash re-delivers the last page) and keeps 7 days. De-duplicate
// by event.id.

import { readFileSync, writeFileSync } from 'node:fs'
import { EventFeedClient } from '@ibubbl/dialer-server'

const apiKey = process.env['IBUBBL_API_KEY']?.trim()
if (!apiKey) {
  console.error('IBUBBL_API_KEY is not set (copy .env.example to .env).')
  process.exit(1)
}
const apiBaseUrl = process.env['IBUBBL_API_BASE_URL']?.trim()
const CURSOR_FILE = '.feed-cursor'

const feed = new EventFeedClient({
  apiKey,
  ...(apiBaseUrl ? { apiBaseUrl } : {}),
  loadCursor: () => {
    try {
      return readFileSync(CURSOR_FILE, 'utf8').trim() || null
    } catch {
      return null
    }
  },
  saveCursor: (cursor) => writeFileSync(CURSOR_FILE, cursor),
  onCursorExpired: () => console.log('cursor expired: starting from the oldest event kept'),
  onRetry: (error, retryInMs) => console.log(`feed: ${error.code}, retrying in ${Math.round(retryInMs / 1000)} s`),
})

process.on('SIGINT', () => feed.stop())
process.on('SIGTERM', () => feed.stop())

console.log('waiting for call events…')
await feed.run((event) => {
  const call = event.data
  console.log(`${event.created_at} ${event.type} ${event.id} call=${String(call['id'])} status=${String(call['status'])}`)
})
console.log('feed stopped')
