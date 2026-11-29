// The app root. <DialerProvider> is mounted ONCE, here, above everything that
// can mount and unmount (a router, tabs, modals). Unmounting it destroys the
// Dialer, and destroying a Dialer while a call rings ends that ring for every
// rep and the dashboard: the caller goes to voicemail. A route change never
// shows the browser's "leave page?" prompt, so only a root mount prevents it.

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DialerProvider } from '@ibubbl/dialer-react'
import { App } from './App.js'
import { tokenProvider } from './token-provider.js'
import './style.css'

const root = document.getElementById('root')
if (!root) throw new Error('#root is missing')

createRoot(root).render(
  <StrictMode>
    <DialerProvider options={{ tokenProvider, logLevel: 'info' }}>
      <App />
    </DialerProvider>
  </StrictMode>,
)
