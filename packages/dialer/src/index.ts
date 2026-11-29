/**
 * Make and take calls on your iBubbl lines from your own UI.
 *
 * @packageDocumentation
 */
export { Dialer } from './api/dialer.js'
export type { CallOptions, ConversationLine, DialerEvents } from './api/dialer.js'
export { Call } from './api/call.js'
export type { CallClosedInfo, CallEvents } from './api/call.js'
export { AudioBlockedError, CallLimitReachedError, CallOwnedElsewhereError, DialerError, RateLimitedError } from './api/errors.js'
export type { DialerLogEntry, DialerLogger, DialerLogLevel, DialerOptions, TokenRequest, TokenResponse } from './api/options.js'
export type {
  AudioDevice, AudioDevices, CallAllowance, CallDirection, CallSnapshot, CallState, CloseReason, DialerErrorCode, DialerLine,
  DialerSnapshot, DialerStatus, LinePreview, LiveCall, PreviewLine,
} from './api/snapshot.js'
