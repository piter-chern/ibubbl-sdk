import { describe, expect, test } from 'vitest'
import {
  createTokenRenewal, END_RETRY_DELAYS_MS, jittered, JITTER_RATIO, refreshTokenWithRetry, scheduledDelay,
  SLOW_LANE_MS, TOKEN_RETRY_DELAYS_MS,
} from './backoff.js'

describe('schedules', () => {
  test('the SDK token schedule is 5 / 15 / 45 s, then a minute', () => {
    expect([...TOKEN_RETRY_DELAYS_MS]).toEqual([5_000, 15_000, 45_000])
    expect(SLOW_LANE_MS).toBe(60_000)
    expect(scheduledDelay(TOKEN_RETRY_DELAYS_MS, 0, SLOW_LANE_MS)).toBe(5_000)
    expect(scheduledDelay(TOKEN_RETRY_DELAYS_MS, 3, SLOW_LANE_MS)).toBe(60_000)
    expect(scheduledDelay(TOKEN_RETRY_DELAYS_MS, 9, null)).toBeNull()
  })

  test('end-call retries: 1, 2, 3, 4 s then 5 s ×9 (#466/#476)', () => {
    expect([...END_RETRY_DELAYS_MS]).toEqual([1_000, 2_000, 3_000, 4_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000])
  })

  test('jitter stays within ±30% and is never negative', () => {
    expect(JITTER_RATIO).toBe(0.3)
    expect(jittered(10_000, () => 0)).toBe(7_000)
    expect(jittered(10_000, () => 0.5)).toBe(10_000)
    expect(jittered(10_000, () => 0.999999)).toBe(13_000)
    expect(jittered(10_000, () => 5)).toBe(13_000)
    expect(jittered(10_000, () => -1)).toBe(7_000)
    expect(jittered(0, () => 0.3)).toBe(0)
  })
})

describe('renewal extras (Retry-After, jitter)', () => {
  test('a Retry-After longer than the schedule stretches the wait; jitter applies to every wait', async () => {
    const waits: number[] = []
    const failures: number[] = []
    const answers: (string | Error)[] = [Object.assign(new Error('x'), { retryAfter: 90_000 }), 'tok']
    const timers: (() => void)[] = []
    const renewal = createTokenRenewal({
      refresh: refreshTokenWithRetry,
      delays: TOKEN_RETRY_DELAYS_MS,
      fetchToken: () => {
        const a = answers.shift()
        return a instanceof Error ? Promise.reject(a) : Promise.resolve(a ?? 'none')
      },
      updateToken: () => {},
      alive: () => true,
      isFatal: () => false,
      isRateLimited: () => false,
      retryAfterMs: (err) => (err as { retryAfter?: number }).retryAfter ?? null,
      jitter: (ms) => ms + 1,
      onHealth: () => {},
      onFailure: (_err, next) => failures.push(next),
      setTimer: (fn, ms) => {
        waits.push(ms)
        timers.push(fn)
      },
    })
    renewal.run()
    await Promise.resolve()
    await Promise.resolve()
    expect(failures).toEqual([90_000])
    expect(waits).toEqual([90_001])
    timers.shift()?.()
    await new Promise((r) => setTimeout(r, 0))
    expect(renewal.isRunning()).toBe(false)
  })
})
