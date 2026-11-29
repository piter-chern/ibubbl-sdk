// The one place that reads backend responses: every field is checked
// before the SDK trusts it, and each reader is pinned by the contract test
// over test/fixtures/backend-pr1.json. A malformed body is a retryable
// failure (never a fatal one: a backend or proxy hiccup must not stop the
// dialer or touch a live call).

import { readAllowance } from '@ibubbl/dialer-protocol'
import type { CallAllowance, CallDirection } from '@ibubbl/dialer-protocol'
import { BackendError } from './types.js'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const dir = (v: unknown): CallDirection | null => (v === 'inbound' || v === 'outbound' ? v : null)

/** A voice token: the JWT and when it expires (ttl_seconds; `expires_at` is the session's end, so it only caps it). */
export function readVoiceToken(v: unknown, nowMs: number): { token: string; expiresAt: number; allowance: CallAllowance | null } {
  if (!isObj(v) || !str(v['token']) || typeof v['ttl_seconds'] !== 'number' || v['ttl_seconds'] <= 0) {
    throw new BackendError('token_unavailable', 'iBubbl returned no usable voice token.')
  }
  let expiresAt = nowMs + v['ttl_seconds'] * 1000
  const session = typeof v['expires_at'] === 'string' ? Date.parse(v['expires_at']) : Number.NaN
  if (Number.isFinite(session)) expiresAt = Math.min(expiresAt, session)
  return { token: v['token'] as string, expiresAt, allowance: readAllowance(v['allowance']) }
}

/** A prepared call attempt. */
export type Prepared = { attemptId: string; lineId: string; lineNumber: string | null; to: string; contactName: string | null; allowance: CallAllowance | null }

/** /calls/prepare's answer. */
export function readPrepared(v: unknown): Prepared {
  if (!isObj(v) || !str(v['attempt_id']) || !str(v['line_id']) || !str(v['to'])) {
    throw new BackendError('call_failed', 'iBubbl returned an unreadable call attempt.')
  }
  return {
    attemptId: v['attempt_id'] as string,
    lineId: v['line_id'] as string,
    lineNumber: strOrNull(v['line_number']),
    to: v['to'] as string,
    contactName: strOrNull(v['contact_name']),
    allowance: readAllowance(v['allowance']),
  }
}

/** A line in the "Calling from" preview. */
export type PreviewLine = {
  readonly id: string
  /** null when the line is no longer this account's (it changed hands). */
  readonly number: string | null
  /** This session may call from it. */
  readonly allowed: boolean
  /** It can place calls now. */
  readonly usable: boolean
}

/** Which line a call would use, and why (conversationLineFor()). */
export type LinePreview = {
  /** The line a call with no lineId would dial from, or null (see `reason`). */
  readonly line: { readonly id: string; readonly number: string | null } | null
  readonly usable: boolean
  /** `line_not_allowed` or `line_unusable` when `line` is null. */
  readonly reason: string | null
  /** A line to offer instead, when there is one. */
  readonly candidate: Readonly<Record<string, unknown>> | null
  readonly conversationLine: PreviewLine | null
  readonly textingLine: PreviewLine | null
  readonly defaultLine: PreviewLine | null
}

const previewLine = (v: unknown): PreviewLine | null =>
  isObj(v) && str(v['id']) ? { id: v['id'] as string, number: strOrNull(v['number']), allowed: v['allowed'] === true, usable: v['usable'] === true } : null

/** /lines/for's answer. */
export function readLinesFor(v: unknown): LinePreview {
  if (!isObj(v) || typeof v['usable'] !== 'boolean') throw new BackendError('call_failed', 'iBubbl returned an unreadable line preview.')
  const line = isObj(v['line']) && str(v['line']['id']) ? { id: v['line']['id'] as string, number: strOrNull(v['line']['number']) } : null
  return {
    line,
    usable: v['usable'],
    reason: strOrNull(v['reason']),
    candidate: isObj(v['candidate']) ? v['candidate'] : null,
    conversationLine: previewLine(v['conversation_line']),
    textingLine: previewLine(v['texting_line']),
    defaultLine: previewLine(v['default_line']),
  }
}

/** A call's details. */
export type CallDetails = { id: string; direction: CallDirection | null; lineId: string | null; lineNumber: string | null; contactName: string | null }

/** GET /calls/{id}'s answer, or null when unreadable. */
export function readCallDetails(v: unknown): CallDetails | null {
  if (!isObj(v) || !str(v['id'])) return null
  return { id: v['id'] as string, direction: dir(v['direction']), lineId: strOrNull(v['line_id']), lineNumber: strOrNull(v['line_number']), contactName: strOrNull(v['contact_name']) }
}

/** A live call of the same user. */
export type WireLiveCall = { id: string; direction: CallDirection; lineNumber: string | null; ownedHere: boolean }

/** GET /calls/live's answer (`{calls: [...]}`); unreadable rows are skipped. */
export function readLiveCalls(v: unknown): WireLiveCall[] {
  const rows = isObj(v) && Array.isArray(v['calls']) ? (v['calls'] as unknown[]) : []
  const out: WireLiveCall[] = []
  for (const r of rows) {
    if (!isObj(r) || !str(r['id'])) continue
    out.push({ id: r['id'] as string, direction: dir(r['direction']) ?? 'inbound', lineNumber: strOrNull(r['line_number']), ownedHere: r['owned_here'] === true })
  }
  return out
}

/** The ring outcome, when the backend knows it (null: ask again / can't say). */
export function readOutcome(v: unknown): 'answered_elsewhere' | 'missed' | 'cancelled' | null {
  const o = isObj(v) ? v['outcome'] : null
  return o === 'answered_elsewhere' || o === 'missed' || o === 'cancelled' ? o : null
}
