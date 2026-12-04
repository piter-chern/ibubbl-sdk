/**
 * Make and take calls on your iBubbl lines from your own UI.
 *
 * @packageDocumentation
 */
export { Dialer } from './api/dialer.js'
export type { AudioInfo, CallOptions, ConversationLine, DialerEvents, LimitReachedInfo, TokenRefreshFailedInfo } from './api/dialer.js'
export { CALL_WARNINGS, DIALER_WARNINGS } from './api/warnings.js'
export type { CallWarningName, DialerWarningName, WarningInfo } from './api/warnings.js'
export { Call } from './api/call.js'
export type { CallClosedInfo, CallEvents } from './api/call.js'
export { AudioBlockedError, CallLimitReachedError, CallOwnedElsewhereError, DIALER_ERRORS, DialerError, RateLimitedError } from './api/errors.js'
export type { DialerErrorInfo } from './api/errors.js'
export type { DialerLogEntry, DialerLogger, DialerLogLevel, DialerOptions, TokenRequest, TokenRequestReason, TokenResponse } from './api/options.js'
export type {
  AllowanceCounter, AllowanceLine, AllowanceLineState, AudioDevice, AudioDevices, CallAllowance, CallDirection, CallSnapshot, CallState, CloseReason, DialerErrorCode, DialerLine,
  DialerSnapshot, DialerStatus, LineCandidate, LinePreview, LiveCall, PreviewLine,
} from './api/snapshot.js'
