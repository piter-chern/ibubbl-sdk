// Executes effects. The handler map is typed over every effect kind, so a
// new kind without a handler fails to compile; at run time an unknown kind
// throws (the effect-coverage test pins both).

import type { Log } from '../log/logger.js'
import type { Effect, EffectKind } from '../state/effects.js'

/** One handler per effect kind. Handlers run synchronously; async work starts and is not awaited. */
export type EffectHandlers = { readonly [K in EffectKind]: (effect: Extract<Effect, { kind: K }>) => void }

/** The executor. */
export type EffectExecutor = {
  execute(effect: Effect): void
  handledKinds(): readonly EffectKind[]
}

/** An executor over `handlers`. A handler that throws is logged, never rethrown. */
export function createEffectExecutor(handlers: EffectHandlers, log: Log): EffectExecutor {
  return {
    execute(effect) {
      const handler = (handlers as Record<string, ((e: Effect) => void) | undefined>)[effect.kind]
      if (!handler) throw new Error(`unhandled effect kind: ${effect.kind}`)
      try {
        handler(effect)
      } catch (err) {
        log.error('effect.failed', { kind: effect.kind, error: err })
      }
    },
    handledKinds: () => Object.keys(handlers) as EffectKind[],
  }
}
