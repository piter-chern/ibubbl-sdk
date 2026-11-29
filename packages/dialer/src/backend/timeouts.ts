// One timeout table (plan §6A): every backend call has a named timeout and
// retry rule here, and only here. http.ts reads the timeout; the callers
// (token-manager.ts, calls-api.ts) read the retry rule.

import {
  ANSWERED_RETRY_MS, CALL_DETAILS_RETRY_MS, END_RETRY_DELAYS_MS, RING_OUTCOME_DEADLINE_MS, RING_OUTCOME_RETRY_MS,
  SLOW_LANE_MS, TOKEN_RETRY_DELAYS_MS,
} from '@ibubbl/dialer-protocol'

/** Every backend call the SDK makes. */
export type BackendCall =
  | 'tokenProvider'
  | 'token'
  | 'prepare'
  | 'linesFor'
  | 'callDetails'
  | 'callByAttempt'
  | 'answered'
  | 'outcome'
  | 'end'
  | 'release'
  | 'live'

/** How a call is retried. */
export type RetryRule =
  | { readonly kind: 'none' }
  /** Waits from `delays`, then `tail` forever (null: stop); jittered; on `online` the pending wait is cut short. */
  | { readonly kind: 'schedule'; readonly delays: readonly number[]; readonly tail: number | null; readonly jitter: true; readonly runOnOnline: boolean }
  /** One retry after `afterMs`. */
  | { readonly kind: 'once'; readonly afterMs: number }
  /** Attempts at these offsets from the start, all within `deadlineMs`. */
  | { readonly kind: 'deadline'; readonly attemptsAtMs: readonly number[]; readonly deadlineMs: number }
  /** A beacon: no response is read. */
  | { readonly kind: 'beacon' }

/** One table row. */
export type TimeoutRule = { readonly timeoutMs: number | null; readonly retry: RetryRule }

/** The table. */
export const TIMEOUTS: Readonly<Record<BackendCall, TimeoutRule>> = {
  tokenProvider: { timeoutMs: 15_000, retry: { kind: 'schedule', delays: TOKEN_RETRY_DELAYS_MS, tail: SLOW_LANE_MS, jitter: true, runOnOnline: true } },
  token: { timeoutMs: 10_000, retry: { kind: 'schedule', delays: TOKEN_RETRY_DELAYS_MS, tail: SLOW_LANE_MS, jitter: true, runOnOnline: true } },
  prepare: { timeoutMs: 10_000, retry: { kind: 'none' } },
  linesFor: { timeoutMs: 5_000, retry: { kind: 'none' } },
  callDetails: { timeoutMs: 5_000, retry: { kind: 'once', afterMs: CALL_DETAILS_RETRY_MS } },
  // An outbound call's id (F10): the attempt's call id may not be written yet when the SDK first asks,
  // so a 404 is retried too, at 1 / 2 / 4 / 8 s (jittered), then given up (it is asked again at open).
  callByAttempt: { timeoutMs: 5_000, retry: { kind: 'schedule', delays: [1_000, 2_000, 4_000, 8_000], tail: null, jitter: true, runOnOnline: false } },
  answered: { timeoutMs: 5_000, retry: { kind: 'once', afterMs: ANSWERED_RETRY_MS } },
  outcome: { timeoutMs: RING_OUTCOME_DEADLINE_MS, retry: { kind: 'deadline', attemptsAtMs: [0, RING_OUTCOME_RETRY_MS], deadlineMs: RING_OUTCOME_DEADLINE_MS } },
  end: { timeoutMs: 12_000, retry: { kind: 'schedule', delays: END_RETRY_DELAYS_MS, tail: null, jitter: true, runOnOnline: true } },
  release: { timeoutMs: null, retry: { kind: 'beacon' } },
  live: { timeoutMs: 5_000, retry: { kind: 'none' } },
}
