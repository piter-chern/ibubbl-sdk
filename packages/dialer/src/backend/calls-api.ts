// The call routes of /embed/dialer/* with their retry rules from
// timeouts.ts: prepare, lines/for, call details, live calls, answered,
// the #457 ring outcome, and ending a call on the voice service (#466/#476).

import { jittered, scheduledDelay } from '@ibubbl/dialer-protocol'
import type { Log } from '../log/logger.js'
import { registeredTimer } from '../platform/disposables.js'
import type { DisposalRegistry } from '../platform/disposables.js'
import type { Scheduler } from '../platform/ports.js'
import type { Http, RoutineRefusal } from './http.js'
import { TIMEOUTS } from './timeouts.js'
import { BackendError } from './types.js'
import type { EndTarget, PrepareRequest } from './types.js'
import { readCallDetails, readLinesFor, readLiveCalls, readOutcome, readPrepared } from './wire-readers.js'
import type { CallDetails, LinePreview, Prepared, WireLiveCall } from './wire-readers.js'

/** by-attempt's answer until outbound_twiml records the call (review F9). */
const CALL_NOT_FOUND_YET: RoutineRefusal = { status: 404, code: 'call_not_found', level: 'debug' }
/** A ring outcome or end for a call this session can no longer see (over, or past the window). */
const CALL_GONE: RoutineRefusal = { status: 404, code: 'call_not_found', level: 'info' }

/** A /calls/end run still waiting to retry (pagehide beacons it, `online` runs it now). */
export type PendingEnd = { readonly target: EndTarget; runNow(): void }

/** The call routes. */
export type CallsApi = {
  prepare(request: PrepareRequest): Promise<Prepared>
  linesFor(to: string): Promise<LinePreview>
  /** One retry after 1 s; null when both fail. */
  callDetails(target: { callId: string } | { attemptId: string }, scope: string): Promise<CallDetails | null>
  live(): Promise<WireLiveCall[]>
  /** Fire and forget; one retry after 3 s on a transient failure. */
  answered(callId: string, scope: string): void
  /** Attempt 1 now, attempt 2 after 1 s, 'unknown' after 3 s. */
  outcome(callId: string, scope: string): Promise<'answered_elsewhere' | 'missed' | 'cancelled' | 'unknown'>
  /** Ends a call on the voice service with keepalive, retrying transient failures. */
  end(target: EndTarget): void
  /** One end request for a live call shown in liveCalls; refusals reject. */
  endLive(callId: string): Promise<void>
  /** End runs waiting for their next attempt. */
  pendingEnds(): readonly PendingEnd[]
}

const isTransient = (err: unknown): boolean =>
  err instanceof BackendError && (err.status === 0 || err.status >= 500)

/** The call routes over `http`. */
export function createCallsApi({ http, credential, scheduler, registry, random, log }: {
  http: Http
  credential: () => string | null
  scheduler: Scheduler
  registry: DisposalRegistry
  random: () => number
  log: Log
}): CallsApi {
  const cred = (): string => {
    const c = credential()
    if (!c) throw new BackendError('session_ended', 'This dialer session has ended.', { status: 401 })
    return c
  }
  const timer = (scope: string, fn: () => void, ms: number) =>
    registeredTimer(registry, (f, t) => scheduler.setTimeout(f, t), scope, fn, ms)
  const sleep = (scope: string, ms: number) => new Promise<void>((resolve) => {
    timer(scope, resolve, ms)
  })
  const pending = new Set<PendingEnd>()
  let endSeq = 0

  return {
    prepare: async (request) => readPrepared(await http.request<unknown>('prepare', '/calls/prepare', { method: 'POST', body: request, credential: cred(), kind: 'call' })),

    // A half-typed number is refused with invalid_number while the user types (F10): debug, not warn.
    linesFor: async (to) => readLinesFor(await http.request<unknown>('linesFor', '/lines/for', {
      method: 'POST', body: { to }, credential: cred(), kind: 'call', routine: { status: 422, code: 'invalid_number', level: 'debug' },
    })),

    async callDetails(target, scope) {
      if ('attemptId' in target) {
        // Outbound: GET /calls/by-attempt/{id} (#165), retried on any 404 and transient failures.
        // 404 not_found (call_not_found) is the normal answer until the call is recorded (F9):
        // logged at debug per attempt, and once at warn if the retries run out without a call id.
        // A bare 404 (no iBubbl code: missing route, older backend) warns each time.
        const rule = TIMEOUTS.callByAttempt.retry
        const path = `/calls/by-attempt/${encodeURIComponent(target.attemptId)}`
        for (let attempt = 0; ; attempt++) {
          try {
            return readCallDetails(await http.request<unknown>('callByAttempt', path, {
              method: 'GET', credential: cred(), kind: 'call', subject: 'call', routine: CALL_NOT_FOUND_YET,
            }))
          } catch (err) {
            const retryable = isTransient(err) || (err instanceof BackendError && err.status === 404)
            const wait = rule.kind === 'schedule' ? scheduledDelay(rule.delays, attempt, rule.tail) : null
            if (!retryable) return null
            if (wait === null) {
              log.warn('backend.failure', { call: 'callByAttempt', gave_up: true, attempts: attempt + 1 })
              return null
            }
            await sleep(scope, jittered(wait, random))
          }
        }
      }
      const path = `/calls/${encodeURIComponent(target.callId)}`
      const rule = TIMEOUTS.callDetails.retry
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          // A call that just rang should be visible: its call_not_found warns.
          return readCallDetails(await http.request<unknown>('callDetails', path, { method: 'GET', credential: cred(), kind: 'call', subject: 'call' }))
        } catch (err) {
          if (attempt === 1 || rule.kind !== 'once' || !isTransient(err)) return null
          await sleep(scope, jittered(rule.afterMs, random))
        }
      }
      return null
    },

    live: async () => readLiveCalls(await http.request<unknown>('live', '/calls/live', { method: 'GET', credential: cred(), kind: 'call' })),

    answered(callId, scope) {
      const rule = TIMEOUTS.answered.retry
      const send = (attempt: number): void => {
        let c: string
        try {
          c = cred()
        } catch {
          return
        }
        void http.request('answered', `/calls/${encodeURIComponent(callId)}/answered`, { method: 'POST', body: {}, credential: c, kind: 'call', subject: 'call' })
          .catch((err: unknown) => {
            if (attempt === 0 && rule.kind === 'once' && isTransient(err)) timer(scope, () => send(1), jittered(rule.afterMs, random))
          })
      }
      send(0)
    },

    outcome(callId, scope) {
      const rule = TIMEOUTS.outcome.retry
      if (rule.kind !== 'deadline') return Promise.resolve('unknown')
      return new Promise((resolve) => {
        let settled = false
        const done = (o: 'answered_elsewhere' | 'missed' | 'cancelled' | 'unknown') => {
          if (settled) return
          settled = true
          cancelDeadline()
          resolve(o)
        }
        const cancelDeadline = timer(scope, () => done('unknown'), rule.deadlineMs)
        const ask = (attempt: number) => {
          let c: string
          try {
            c = cred()
          } catch {
            done('unknown')
            return
          }
          http.request<unknown>('outcome', `/calls/${encodeURIComponent(callId)}/outcome?attempt=${attempt + 1}`, {
            method: 'GET', credential: c, kind: 'call', subject: 'call', routine: CALL_GONE,
          })
            .then((res) => {
              // ringing / answered_here / anything else: not known yet → ask again, then 'unknown'.
              const o = readOutcome(res)
              if (o) done(o)
              else next(attempt)
            })
            .catch(() => next(attempt))
        }
        const next = (attempt: number) => {
          if (settled) return
          const at = rule.attemptsAtMs[attempt + 1]
          const prev = rule.attemptsAtMs[attempt] ?? 0
          if (at === undefined) {
            done('unknown')
            return
          }
          timer(scope, () => ask(attempt + 1), Math.max(0, at - prev))
        }
        ask(0)
      })
    },

    end(target) {
      const rule = TIMEOUTS.end.retry
      const scope = `end:${++endSeq}`
      let attempt = 0
      let entry: PendingEnd | null = null
      let cancelWait: () => void = () => {}
      const send = (): void => {
        if (entry) pending.delete(entry)
        entry = null
        let c: string
        try {
          c = cred()
        } catch {
          return
        }
        void http.request('end', '/calls/end', { method: 'POST', body: target, credential: c, kind: 'call', keepalive: true, subject: 'call', routine: CALL_GONE })
          .catch((err: unknown) => {
            if (!isTransient(err) || rule.kind !== 'schedule') return
            const wait = scheduledDelay(rule.delays, attempt, rule.tail)
            attempt += 1
            if (wait === null) {
              log.warn('backend.failure', { call: 'end', gave_up: true })
              return
            }
            const me: PendingEnd = {
              target,
              runNow: () => {
                cancelWait()
                send()
              },
            }
            entry = me
            pending.add(me)
            cancelWait = timer(scope, send, jittered(wait, random))
          })
      }
      send()
    },

    endLive: async (callId) => {
      await http.request('end', '/calls/end', { method: 'POST', body: { call_id: callId }, credential: cred(), kind: 'call', subject: 'call', routine: CALL_GONE })
    },

    pendingEnds: () => [...pending],
  }
}
