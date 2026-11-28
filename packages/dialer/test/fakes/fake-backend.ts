// A fake iBubbl backend on the fake fetch, plus a fake tokenProvider. Every
// route answers like the PR-1 placeholders in src/backend/types.ts.

import type { CallAllowance, MintTokenResponse } from '@ibubbl/dialer-protocol'
import type { FakeFetch, FakeResponse, FakeScheduler } from './fake-platform.js'

/** A JWT-shaped fake voice token (the redaction test looks for it). */
export const fakeJwt = (n: number): string => `eyJhbGciOiJIUzI1NiJ9.eyJpZCI6${n}fake.c2lnbmF0dXJl${n}`

/** An allowance with nothing used. */
export function allowance(overrides: Partial<CallAllowance> = {}): CallAllowance {
  const c = (used: number, limit: number | null) => ({ used, limit })
  return {
    mode: 'enforce',
    resets_at: '2026-11-29T05:00:00Z',
    session: { calls_last_10_min: c(0, 10), at_once: c(0, 1) },
    customer: { calls_today: c(0, 100), numbers_today: c(0, 50), at_once: c(0, 1), minutes_today: c(0, null) },
    lines: [{ line_number: '+19175550111', state: 'ok', calls_last_minute: c(0, 5), calls_last_hour: c(0, 60), calls_today: c(0, 100), numbers_today: c(0, 50), at_once: c(0, 1) }],
    ...overrides,
  }
}

/** The fake backend's knobs and counters. */
export class FakeBackend {
  mints = 0
  voiceTokens = 0
  /** Errors the tokenProvider throws next (one per call), before answering. */
  readonly providerFailures: unknown[] = []
  /** Responses /calls/prepare gives next (one per call), before the default. */
  readonly prepareQueue: (FakeResponse | 'network-error' | 'hang')[] = []
  readonly tokenQueue: (FakeResponse | 'network-error')[] = []
  outcome: 'answered_elsewhere' | 'missed' | 'cancelled' | 'ringing' | 'unknown' = 'answered_elsewhere'
  live: { id: string; direction: 'inbound' | 'outbound'; line_number: string | null; owned_here: boolean }[] = []
  sessionId = 'sess_1'
  maxCalls = 10
  attemptSeq = 0
  credentialTtlMs = 15 * 60_000
  voiceTtlS = 600

  constructor(readonly fetch: FakeFetch, readonly scheduler: FakeScheduler) {
    fetch.route('POST /token', () => this.tokenQueue.shift() ?? this.#voice())
    fetch.route('POST /calls/prepare', (body) => {
      const next = this.prepareQueue.shift()
      if (next) return next
      const b = body as { to: string; line_id?: string }
      this.attemptSeq += 1
      return { status: 200, body: { attempt_id: `att_${this.attemptSeq}`, line_id: b.line_id ?? 'line_1', line_number: '+19175550111', to: b.to, contact_name: 'Dana Contact', allowance: allowance() } }
    })
    fetch.route('POST /lines/for', () => ({ status: 200, body: { conversation_line: { id: 'line_2', number: '+19175550122' }, texting_line: null, default_line: { id: 'line_1', number: '+19175550111' }, usable: true, reason: null } }))
    fetch.route('GET /calls/live', () => ({ status: 200, body: { data: this.live } }))
    fetch.route('GET /calls/by-attempt/*', () => ({ status: 200, body: { id: 'call_out_1', direction: 'outbound', line_id: 'line_1', line_number: '+19175550111', contact_name: 'Dana Contact', status: 'ringing' } }))
    fetch.route('GET /calls/*/outcome', () => ({ status: 200, body: { outcome: this.outcome } }))
    fetch.route('GET /calls/*', (_b, path) => ({ status: 200, body: { id: path.split('/')[2] ?? '', direction: 'inbound', line_id: 'line_1', line_number: '+19175550111', contact_name: 'Casey Caller', status: 'ringing' } }))
    fetch.route('POST /calls/*/answered', () => ({ status: 204 }))
    fetch.route('POST /calls/end', () => ({ status: 204 }))
  }

  #voice(): FakeResponse {
    this.voiceTokens += 1
    return { status: 200, body: { token: fakeJwt(this.voiceTokens), identity: 'customer_x', ttl_seconds: this.voiceTtlS, expires_at: new Date(this.scheduler.now + this.voiceTtlS * 1000).toISOString(), allowance: allowance() } }
  }

  /** The tokenProvider an app would pass. */
  readonly provider = async (req: { sessionId: string | null; reason: string }): Promise<MintTokenResponse> => {
    this.lastProviderRequest = req
    const failure = this.providerFailures.shift()
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- apps' providers throw anything; the SDK must cope
    if (failure !== undefined) throw failure
    this.mints += 1
    return {
      token: `t_tok${this.mints}abcdef.s3cretS3cretS3cret${this.mints}`,
      session_id: this.sessionId,
      expires_at: new Date(this.scheduler.now + this.credentialTtlMs).toISOString(),
      lines: [{ id: 'line_1', number: '+19175550111' }, { id: 'line_2', number: '+19175550122' }],
      default_line_id: 'line_1',
      inbound: true,
      max_calls_per_token: this.maxCalls,
      allowance: allowance(),
    }
  }

  lastProviderRequest: { sessionId: string | null; reason: string } | null = null
}
