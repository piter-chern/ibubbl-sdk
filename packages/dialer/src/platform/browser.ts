// Browser implementations of the platform ports. Nothing runs at import
// time: every global is read inside a function, so the SDK can be imported
// during server-side rendering.

import type {
  BeaconPort, Cancel, FetchLike, KeyValueStorage, MediaDevicesPort, PageLifecycle, Platform, SilentAudioPort, TabChannel,
} from './ports.js'

/** A tiny silent WAV (44 bytes of header, no samples). */
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='

const hasWindow = (): boolean => typeof window !== 'undefined'

function on(target: EventTarget, type: string, listener: (event: Event) => void): Cancel {
  target.addEventListener(type, listener)
  let done = false
  return () => {
    if (done) return
    done = true
    target.removeEventListener(type, listener)
  }
}

function sessionStore(): KeyValueStorage | null {
  try {
    const s = window.sessionStorage
    const probe = '__ibubbl_probe__'
    s.setItem(probe, '1')
    s.removeItem(probe)
    return {
      get: (key) => {
        try {
          return s.getItem(key)
        } catch {
          return null
        }
      },
      set: (key, value) => {
        try {
          s.setItem(key, value)
        } catch {
          // full or blocked: the session id is a convenience only
        }
      },
      remove: (key) => {
        try {
          s.removeItem(key)
        } catch {
          // ignore
        }
      },
    }
  } catch {
    return null
  }
}

function lifecycle(): PageLifecycle {
  let promptMessage: string | null = null
  let removePrompt: Cancel | null = null
  return {
    onPageHide: (listener) => on(window, 'pagehide', (e) => listener({ persisted: (e as PageTransitionEvent).persisted })),
    onPageShow: (listener) => on(window, 'pageshow', (e) => listener({ persisted: (e as PageTransitionEvent).persisted })),
    onVisible: (listener) => on(document, 'visibilitychange', () => {
      if (document.visibilityState === 'visible') listener()
    }),
    onResume: (listener) => on(document, 'resume', () => listener()),
    onOnline: (listener) => on(window, 'online', () => listener()),
    onOffline: (listener) => on(window, 'offline', () => listener()),
    isOnline: () => typeof navigator === 'undefined' || navigator.onLine,
    setLeavePrompt: (message) => {
      promptMessage = message
      if (message && !removePrompt) {
        removePrompt = on(window, 'beforeunload', (e) => {
          if (!promptMessage) return
          e.preventDefault()
          // Older browsers show the prompt only with a returnValue.
          Reflect.set(e, 'returnValue', promptMessage)
        })
      } else if (!message && removePrompt) {
        removePrompt()
        removePrompt = null
      }
    },
  }
}

function beacon(): BeaconPort {
  return {
    send(url, body) {
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
          if (navigator.sendBeacon(url, new Blob([body], { type: 'text/plain;charset=UTF-8' }))) return true
        }
        void fetch(url, {
          method: 'POST',
          body,
          keepalive: true,
          credentials: 'omit',
          headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        }).catch(() => {})
        return true
      } catch {
        return false
      }
    },
  }
}

function channel(name: string): TabChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null
  try {
    const bc = new BroadcastChannel(name)
    return {
      post: (message) => {
        try {
          bc.postMessage(message)
        } catch {
          // closed
        }
      },
      onMessage: (listener) => on(bc, 'message', (e) => listener((e as MessageEvent).data)),
      close: () => bc.close(),
    }
  } catch {
    return null
  }
}

function mediaDevices(): MediaDevicesPort | null {
  const md = typeof navigator !== 'undefined' ? (navigator.mediaDevices as MediaDevices | undefined) : undefined
  if (!md) return null
  return {
    getUserMedia: (constraints) => md.getUserMedia(constraints),
    enumerateDevices: async () => (await md.enumerateDevices()).map((d) => ({ deviceId: d.deviceId, kind: d.kind, label: d.label, groupId: d.groupId })),
    onDeviceChange: (listener) => on(md, 'devicechange', () => listener()),
  }
}

function silentAudio(): SilentAudioPort | null {
  if (typeof Audio === 'undefined') return null
  return {
    play: () => {
      const el = new Audio(SILENT_WAV)
      el.muted = false
      el.volume = 0
      return el.play()
    },
  }
}

const browserFetch: FetchLike = (url, init) => fetch(url, init)

/** The platform of the browser the SDK runs in. Call it only in a browser. */
export function browserPlatform(): Platform {
  if (!hasWindow()) throw new Error('@ibubbl/dialer runs in a browser: there is no window here.')
  return {
    clock: { now: () => Date.now() },
    scheduler: {
      setTimeout: (fn, ms) => {
        const id = window.setTimeout(fn, ms)
        return () => window.clearTimeout(id)
      },
    },
    random: () => Math.random(),
    storage: sessionStore(),
    lifecycle: lifecycle(),
    beacon: beacon(),
    fetch: browserFetch,
    channel,
    mediaDevices: mediaDevices(),
    silentAudio: silentAudio(),
  }
}
