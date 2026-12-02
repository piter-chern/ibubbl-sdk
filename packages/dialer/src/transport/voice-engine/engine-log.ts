// The voice SDK's log lines in the dialer's own words, before debugLog
// forwards them to the integrator's logger. Its "[TwilioVoice]" prefix reads
// "[voice]", its hosts "voice-service", its 5-digit error numbers are
// dropped, and any other mention of the provider reads "voice". Here, in the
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
const PROVIDER_NAME = /twilio/gi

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
      .replace(PROVIDER_NAME, voiceFor)
  } catch {
    return '[unreadable log line]'
  }
}
