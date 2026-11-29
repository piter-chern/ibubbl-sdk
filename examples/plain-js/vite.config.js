// The page and the token server share one origin: /api goes to
// examples/node-token-server on 127.0.0.1:8787 (npm start there first).
import { defineConfig } from 'vite'

const api = { '/api': 'http://127.0.0.1:8787' }

// eslint-disable-next-line import-x/no-default-export -- Vite reads the default export
export default defineConfig({
  server: { port: 5173, strictPort: true, proxy: api },
  preview: { port: 5173, strictPort: true, proxy: api },
})
