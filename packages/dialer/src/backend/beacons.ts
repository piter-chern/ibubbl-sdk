// Page-close beacons (plan §3, review M8): text/plain bodies with the
// credential inside, so the browser sends them without a CORS preflight
// and they outlive the page. Started synchronously, never awaited.

import type { Log } from '../log/logger.js'
import type { BeaconPort } from '../platform/ports.js'
import type { EndTarget } from './types.js'

/** The two beacons. */
export type Beacons = {
  /** POST /token/release {credential}. */
  releaseToken(credential: string): boolean
  /** POST /calls/end {credential, call_id | attempt_id}. */
  endCall(credential: string, target: EndTarget): boolean
}

/** Beacons sent to `base` (the /embed/dialer base URL). */
export function createBeacons({ beacon, base, log }: { beacon: BeaconPort; base: string; log: Log }): Beacons {
  const send = (path: string, body: Record<string, unknown>): boolean => {
    let ok: boolean
    try {
      ok = beacon.send(base + path, JSON.stringify(body))
    } catch {
      ok = false
    }
    log.debug('beacon.sent', { path, queued: ok })
    return ok
  }
  return {
    releaseToken: (credential) => send('/token/release', { credential }),
    endCall: (credential, target) => send('/calls/end', { credential, ...target }),
  }
}
