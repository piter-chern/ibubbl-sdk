// The voice SDK's log lines in the dialer's own words, before debugLog
// forwards them to the integrator's logger. Its "[TwilioVoice]" prefix reads
// "[voice]", its hosts "voice-service", its 5-digit error numbers are
// dropped, its "callsid" term reads "callid", and any other mention of the
// provider reads "voice". Here, in the
// adapter, because only the adapter may know the provider (CLAUDE.md); the
// dashboard's iframe applies the same rules (lib/embed-dialer-log.ts
// neutralizeVendorText). Runs before scrubText, which still removes secrets.

// The voice SDK's error numbers are 20xxx, 31xxx and 53xxx; nothing else in
// its lines is a 5-digit number in those ranges next to a name or a code key.
const PROVIDER_CODE = '(?:20|31|53)\\d{3}'
const PROVIDER_PREFIX = /\[TwilioVoice\]/g
// A URL or bare host on the provider's domain, with port and path, up to
// whitespace, a quote or a closing bracket (so JSON around it stays valid).
const PROVIDER_HOST = /\b(?:(?:https?|wss?):\/\/)?[\w.-]*\btwilio\.com(?::\d+)?(?:\/[^\s"'`)\]}]*)?/gi
// "ConnectionError (31005)" → "ConnectionError".
const NAMED_CODE = new RegExp(`\\b([A-Z][A-Za-z]+) \\(${PROVIDER_CODE}\\)`, 'g')
// "code":31005 / code: 31005 / code=31005 → the same key with "[voice]".
const KEYED_CODE = new RegExp(`(\\bcode"?\\s*[:=]\\s*)${PROVIDER_CODE}\\b`, 'gi')
// The voice SDK's "CallSid" / "callSid" / "callsid" / "call_sid" (a key or a
// word in its messages) → the same key in neutral words, case kept:
// CallSid → CallId, callsid → callid, call_sid → call_id, CALLSID → CALLID.
// Whole word only, so "CallSidCount" is left alone. The SID values
// themselves (CA + 32 hex) are removed afterwards by the scrubber.
const CALL_SID_TERM = /\b(call_?)(sid)\b/gi
const PROVIDER_NAME = /twilio/gi

/** "sid" → "id" in the case it was written: Sid → Id, sid → id, SID → ID. */
function idFor(_match: string, call: string, sid: string): string {
  if (sid === sid.toUpperCase()) return `${call}ID`
  return `${call}${sid.charAt(0) === 'S' ? 'Id' : 'id'}`
}

/** The provider's name keeps its case: Name → Voice, name → voice, NAME → VOICE. */
function voiceFor(word: string): string {
  if (word === word.toUpperCase()) return 'VOICE'
  return word.startsWith(word.charAt(0).toUpperCase()) ? 'Voice' : 'voice'
}

/** A voice SDK log line in the dialer's own words. Never throws. */
export function rewriteEngineLine(text: string): string {
  try {
    return text
      .replace(PROVIDER_PREFIX, '[voice]')
      .replace(PROVIDER_HOST, 'voice-service')
      .replace(NAMED_CODE, '$1')
      .replace(KEYED_CODE, '$1"[voice]"')
      .replace(CALL_SID_TERM, idFor)
      .replace(PROVIDER_NAME, voiceFor)
  } catch {
    return '[unreadable log line]'
  }
}
