// Every warning the SDK can raise, with what it means and what a rep UI
// should do. The catalog lives in @ibubbl/dialer-protocol (so the engine's
// snapshot types can name the warnings) and is re-exported here.

export { CALL_WARNINGS, DIALER_WARNINGS } from '@ibubbl/dialer-protocol'
export type { CallWarningName, DialerWarningName, WarningInfo } from '@ibubbl/dialer-protocol'
