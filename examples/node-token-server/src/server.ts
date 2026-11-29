// npm start: the token server on 127.0.0.1:8787. The Vite examples proxy
// /api here, so the page and this server share one origin.

import { createApp } from './app.js'
import { readConfig } from './config.js'

let config
try {
  config = readConfig(process.env)
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
}

const { port, lineIds, allowedOrigins } = config
createApp(config).listen(port, '127.0.0.1', () => {
  console.log(`token server on http://127.0.0.1:${port} (${lineIds.length} line(s); origins ${allowedOrigins.join(', ')})`)
})
