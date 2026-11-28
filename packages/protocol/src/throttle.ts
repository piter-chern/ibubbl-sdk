// The error throttle. Ported from the dashboard's lib/embed-dialer-protocol.ts
// (origin/main 91bab12). Pure: the caller passes the time in.

import type { ErrorSource } from './states.js'

/** The voice service repeats some device errors on every reconnect attempt
 *  while the network is down: at most one error per (code, source, call_ref)
 *  in this window. Token attempts are exempt: they are already 5–60 s apart
 *  and each one carries its own retry_in_s. */
export const ERROR_THROTTLE_MS = 10_000

/** What the throttle needs to know about an error. */
export type ThrottledError = { code: string; source: ErrorSource; call_ref?: string | undefined }

/** Decides whether an error goes out now. */
export type ErrorThrottle = { allow(message: ThrottledError, nowMs: number): boolean }

/** An error throttle with its own memory (keeps at most ~100 keys). */
export function createErrorThrottle(windowMs: number = ERROR_THROTTLE_MS): ErrorThrottle {
  const last = new Map<string, number>()
  return {
    allow(message, nowMs) {
      if (message.source === 'token') return true
      const key = `${message.code}|${message.source}|${message.call_ref ?? ''}`
      const prev = last.get(key)
      if (prev !== undefined && nowMs - prev < windowMs) return false
      last.set(key, nowMs)
      if (last.size > 100) {
        for (const [k, t] of last) if (nowMs - t >= windowMs) last.delete(k)
      }
      return true
    },
  }
}
