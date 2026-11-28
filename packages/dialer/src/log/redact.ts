// The one redactor every log entry goes through before it leaves the SDK
// (plan §6A "Structured, redactable logging"). Keys decide first: secrets
// and personal names/ids are replaced whatever they hold, phone-number keys
// keep their last 4 digits; every other string goes through protocol's
// scrubText (tokens, credentials, JWTs, voice-service ids, long base64url
// runs out; phone numbers masked).

import { maskPhone, REDACTED, scrubText, SENSITIVE_KEY } from '@ibubbl/dialer-protocol'

/** Keys holding personal names or the client's user id. */
const PERSONAL_KEY = /^(contact_?name|contactname|caller_?name|display_?name|name|external_?user_?id|externaluserid|user_?id|email)$/i
/** Keys holding phone numbers. */
const PHONE_KEY = /(number|phone|^to$|^from$|remote)/i

const MAX_DEPTH = 4

/** A copy of `fields` safe to hand to any logger. Never throws. */
export function redactFields(fields: Readonly<Record<string, unknown>>): Record<string, unknown> {
  try {
    return redactObject(fields, 0, new WeakSet())
  } catch {
    return { redaction: 'failed' }
  }
}

function redactObject(value: Readonly<Record<string, unknown>>, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    out[key] = redactValue(key, value[key], depth, seen)
  }
  return out
}

function redactValue(key: string, value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value
  if (SENSITIVE_KEY.test(key) || PERSONAL_KEY.test(key)) return REDACTED
  if (typeof value === 'string') {
    if (PHONE_KEY.test(key) && /\d{4}/.test(value.replace(/\D/g, ''))) return maskPhone(value)
    return scrubText(value)
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint' || typeof value === 'symbol') return String(value)
  if (typeof value === 'function') return '[function]'
  if (value instanceof Error) return `${value.name}: ${scrubText(value.message)}`
  if (seen.has(value)) return '[circular]'
  if (depth >= MAX_DEPTH) return '[object]'
  seen.add(value)
  if (Array.isArray(value)) return value.slice(0, 20).map((v: unknown) => redactValue(key, v, depth + 1, seen))
  return redactObject(value as Record<string, unknown>, depth + 1, seen)
}
