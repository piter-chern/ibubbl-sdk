import { describe, expect, test } from 'vitest'
import {
  DESTROY_WHILE_RINGING, REGISTRATION_STABLE_MS, DIALER_EVENT_TYPES, DIALER_STATUSES, DIALER_TABLE, DIALER_USER_EVENTS, INITIAL_DIALER, OFFLINE, REGISTRATION_LOST, transitionDialer,
} from './dialer-machine.js'
import type { DialerEvent, DialerEventType, DialerModel, DialerStatus } from './dialer-machine.js'
import type { Effect } from './effects.js'
import { EFFECT_KINDS, pageCloseOrder } from './effects.js'

function sample(type: DialerEventType): DialerEvent {
  switch (type) {
    case 'refreshFailed': return { type, error: { code: 'token_unavailable', retryable: true }, fatal: false, retryInMs: 5_000, callLive: false }
    case 'startFailed': return { type, error: { code: 'microphone_unavailable', retryable: false } }
    case 'destroy': return { type, ringing: [] }
    case 'registrationLapsed': return { type, callLive: false }
    default: return { type }
  }
}

const modelIn = (status: DialerStatus, patch: Partial<DialerModel> = {}): DialerModel => ({
  ...INITIAL_DIALER,
  status,
  hasCredentials: status !== 'idle',
  registered: status === 'ready' || status === 'refreshing',
  ...patch,
})

const kinds = (effects: readonly Effect[]) => effects.map((e) => (e.kind === 'emit' ? `emit:${e.event.name}` : e.kind))

function run(m: DialerModel, events: DialerEvent[]) {
  const effects: Effect[] = []
  const outcomes: string[] = []
  for (const e of events) {
    const r = transitionDialer(m, e)
    outcomes.push(r.outcome)
    effects.push(...r.effects)
    m = r.state
  }
  return { m, effects, outcomes }
}

describe('the dialer table', () => {
  test('covers every (state, event) pair', () => {
    expect(Object.keys(DIALER_TABLE).sort()).toEqual([...DIALER_STATUSES].sort())
    for (const s of DIALER_STATUSES) expect(Object.keys(DIALER_TABLE[s]).sort(), s).toEqual([...DIALER_EVENT_TYPES].sort())
  })

  test('ignored / invalid_state cells return the same object and no effects; only user commands are invalid', () => {
    for (const s of DIALER_STATUSES) {
      const m = modelIn(s)
      for (const t of DIALER_EVENT_TYPES) {
        const cell = DIALER_TABLE[s][t]
        if (typeof cell === 'function') {
          const r = transitionDialer(m, sample(t))
          if (r.outcome === 'ignored') {
            expect(r.state).toBe(m)
            expect(r.effects).toHaveLength(0)
          }
          continue
        }
        if (cell === 'invalid_state') expect(DIALER_USER_EVENTS.has(t)).toBe(true)
        const r = transitionDialer(m, sample(t))
        expect(r.state, `${s} × ${t}`).toBe(m)
        expect(r.effects).toHaveLength(0)
        expect(r.outcome).toBe(cell)
      }
    }
  })
})

describe('lifecycle', () => {
  test('idle → starting → (credentials → register) → ready', () => {
    const r = run(INITIAL_DIALER, [{ type: 'start' }, { type: 'credentialsReady' }, { type: 'registered' }])
    expect(r.m.status).toBe('ready')
    expect(kinds(r.effects)).toEqual(['token.refresh', 'transport.register', 'emit:ready'])
  })

  test('a refresh during start only updates the token', () => {
    const r = run(modelIn('starting'), [{ type: 'credentialsReady' }])
    expect(kinds(r.effects)).toEqual(['transport.updateToken'])
  })

  test('ready ⇄ refreshing', () => {
    const r = run(modelIn('ready'), [{ type: 'refreshStarted' }, sample('refreshFailed'), { type: 'credentialsReady' }])
    expect(r.outcomes).toEqual(['applied', 'applied', 'applied'])
    expect(r.m.status).toBe('ready')
    expect(kinds(r.effects)).toEqual(['emit:tokenRefreshFailed', 'transport.updateToken'])
  })

  test('a fatal refresh failure stops the dialer and tears down the device', () => {
    for (const s of ['starting', 'ready', 'refreshing', 'degraded'] as const) {
      const r = transitionDialer(modelIn(s), { type: 'refreshFailed', error: { code: 'session_ended', retryable: false }, fatal: true, retryInMs: null, callLive: false })
      expect(r.state.status, s).toBe('stopped')
      expect(kinds(r.effects)).toEqual(['transport.destroy', 'emit:error'])
    }
  })

  test('mic denied at start → stopped; start() again restarts', () => {
    const r = run(modelIn('starting'), [sample('startFailed'), { type: 'start' }])
    expect(r.m.status).toBe('starting')
    expect(r.m.error).toBeNull()
    expect(kinds(r.effects)).toEqual(['transport.destroy', 'emit:error', 'token.refresh'])
  })

  test('destroy from anywhere: release token (when held), destroy device, release media, destroyed; then absorbing', () => {
    for (const s of DIALER_STATUSES.filter((x) => x !== 'destroyed')) {
      const r = transitionDialer(modelIn(s), { type: 'destroy', ringing: [] })
      expect(r.state.status).toBe('destroyed')
      const want = s === 'idle' ? ['transport.destroy', 'media.release', 'emit:destroyed'] : ['beacon.releaseToken', 'transport.destroy', 'media.release', 'emit:destroyed']
      expect(kinds(r.effects), s).toEqual(want)
    }
    const d = modelIn('destroyed')
    for (const t of DIALER_EVENT_TYPES) expect(transitionDialer(d, sample(t)).state).toBe(d)
    expect(transitionDialer(d, { type: 'start' }).outcome).toBe('invalid_state')
  })
})

describe('R7-1: destroy while a call is in incoming', () => {
  test('→ transport.ignore per ringing call + warning destroy_while_ringing + the full teardown → destroyed', () => {
    for (const s of DIALER_STATUSES.filter((x) => x !== 'destroyed')) {
      const r = transitionDialer(modelIn(s), { type: 'destroy', ringing: ['c_1', 'c_2'] })
      expect(r.state.status, s).toBe('destroyed')
      const teardown = s === 'idle' ? ['transport.destroy', 'media.release', 'emit:destroyed'] : ['beacon.releaseToken', 'transport.destroy', 'media.release', 'emit:destroyed']
      expect(kinds(r.effects), s).toEqual(['transport.ignore', 'transport.ignore', 'emit:warning', ...teardown])
      expect(r.effects[2]).toEqual({ kind: 'emit', target: 'dialer', event: { name: 'warning', warning: DESTROY_WHILE_RINGING } })
    }
    const d = modelIn('destroyed')
    expect(transitionDialer(d, { type: 'destroy', ringing: ['c_1'] }).state).toBe(d)
  })
})

describe('review 2: a fatal stop with a live call defers the device teardown to the call\'s end', () => {
  test('stopped + error now, transport.destroy only on callsEnded', () => {
    const r = run(modelIn('ready'), [
      { type: 'refreshFailed', error: { code: 'session_ended', retryable: false }, fatal: true, retryInMs: null, callLive: true },
      { type: 'callsEnded' },
      { type: 'callsEnded' },
    ])
    expect(kinds(r.effects)).toEqual(['transport.unregister', 'emit:error', 'transport.destroy'])
    expect(r.m.registered).toBe(false)
    expect(r.outcomes[2]).toBe('ignored')
    expect(r.m.status).toBe('stopped')
    expect(transitionDialer(modelIn('ready'), { type: 'callsEnded' }).outcome).toBe('ignored')
  })
})

describe('review 8: registrationStable', () => {
  test('a re-register that held re-arms the automatic try; a drop before it cancels the timer', () => {
    const r = run(modelIn('ready'), [{ type: 'unregistered' }, { type: 'reregisterDue' }, { type: 'registered' }])
    expect(r.effects.slice(-1)).toEqual([{ kind: 'timer.start', scope: 'dialer', name: 'registrationStable', ms: REGISTRATION_STABLE_MS, jitter: false }])
    expect(transitionDialer(r.m, { type: 'registrationStable' }).state.reregisterUsed).toBe(false)
    const dropped = transitionDialer(r.m, { type: 'unregistered' })
    expect(kinds(dropped.effects)).toEqual(['timer.cancel', 'emit:warning'])
    expect(transitionDialer(dropped.state, { type: 'registrationStable' }).outcome).toBe('ignored')
    expect(transitionDialer(modelIn('ready'), { type: 'registrationStable' }).outcome).toBe('ignored')
    const offline = run(modelIn('ready'), [{ type: 'offline' }, { type: 'unregistered' }, { type: 'reregisterDue' }, { type: 'registered' }])
    expect(kinds(offline.effects).slice(-1)).toEqual(['timer.start'])
  })
})

describe('no re-register loop', () => {
  test('two unregistered → exactly one re-register, then degraded + registration_lost', () => {
    const r = run(modelIn('ready'), [{ type: 'unregistered' }, { type: 'reregisterDue' }, { type: 'unregistered' }, { type: 'reregisterDue' }])
    expect(kinds(r.effects).filter((k) => k === 'transport.register')).toHaveLength(1)
    expect(kinds(r.effects)).toEqual(['timer.start', 'transport.register', 'timer.cancel', 'emit:warning'])
    expect(r.m.status).toBe('degraded')
    expect(r.m.warnings).toEqual([REGISTRATION_LOST])
    expect(r.effects[0]).toMatchObject({ kind: 'timer.start', name: 'reregister', jitter: true })
  })

  test('the re-register working brings it back to ready (and does not re-arm the automatic try)', () => {
    const r = run(modelIn('ready'), [{ type: 'unregistered' }, { type: 'reregisterDue' }, { type: 'registered' }, { type: 'unregistered' }])
    expect(r.m.status).toBe('degraded')
    expect(kinds(r.effects).slice(-1)).toEqual(['emit:warning'])
  })

  test('reconnect() after registration_lost re-registers and clears on success; and re-arms the one automatic try', () => {
    const lost = run(modelIn('ready'), [{ type: 'unregistered' }, { type: 'unregistered' }]).m
    const r = run(lost, [{ type: 'reconnect' }, { type: 'registered' }])
    expect(kinds(r.effects)).toEqual(['timer.cancel', 'token.refresh', 'transport.register', 'emit:warningCleared'])
    expect(r.m.status).toBe('ready')
    expect(r.m.reregisterUsed).toBe(false)
    expect(transitionDialer(modelIn('ready'), { type: 'reconnect' }).outcome).toBe('ignored')
    expect(transitionDialer(modelIn('idle'), { type: 'reconnect' }).outcome).toBe('invalid_state')
  })

  test('a registration failure while starting counts as the first drop', () => {
    const r = run(modelIn('starting'), [{ type: 'registrationFailed' }])
    expect(r.m.status).toBe('degraded')
    expect(kinds(r.effects)).toEqual(['timer.start'])
  })
})

describe('network and wall clock', () => {
  test('offline → degraded + warning; online → token refresh, back to ready once registered', () => {
    const r = run(modelIn('ready'), [{ type: 'offline' }, { type: 'offline' }, { type: 'online' }])
    expect(kinds(r.effects)).toEqual(['emit:warning', 'token.refresh', 'emit:warningCleared'])
    expect(r.m.status).toBe('ready')
    expect(r.m.warnings).toEqual([])
    expect(r.outcomes[1]).toBe('ignored')
  })

  test('online while unregistered stays degraded', () => {
    const r = run(modelIn('ready'), [{ type: 'offline' }, { type: 'unregistered' }, { type: 'online' }])
    expect(r.m.status).toBe('degraded')
  })

  test('registered while still offline stays degraded until online', () => {
    const r = run(modelIn('ready'), [{ type: 'offline' }, { type: 'unregistered' }, { type: 'registered' }])
    expect(r.m.status).toBe('degraded')
    expect(r.m.registered).toBe(true)
    expect(run(r.m, [{ type: 'online' }]).m.status).toBe('ready')
  })

  test('online without having been offline (ready) is a no-op; while starting it kicks the token', () => {
    expect(transitionDialer(modelIn('ready'), { type: 'online' }).outcome).toBe('ignored')
    expect(kinds(transitionDialer(modelIn('starting', { online: false }), { type: 'online' }).effects)).toEqual(['token.refresh'])
    expect(transitionDialer(modelIn('ready', { online: false }), { type: 'online' }).outcome).toBe('applied')
  })

  test('idle / stopped / starting just track online state', () => {
    for (const s of ['idle', 'stopped', 'starting'] as const) {
      const off = transitionDialer(modelIn(s), { type: 'offline' })
      expect(off.state.online, s).toBe(false)
      expect(transitionDialer(off.state, { type: 'offline' }).outcome).toBe('ignored')
    }
    expect(transitionDialer(modelIn('idle'), { type: 'online' }).outcome).toBe('ignored')
    expect(transitionDialer(modelIn('idle', { online: false }), { type: 'online' }).state.online).toBe(true)
  })

  test('visible / resume / late timer → a wall-clock token check; voice token refusal and expiry → refresh', () => {
    expect(transitionDialer(modelIn('ready'), { type: 'wallClockCheck' }).effects).toEqual([{ kind: 'token.refresh', reason: 'wall_clock' }])
    expect(transitionDialer(modelIn('ready'), { type: 'tokenRejected' }).effects).toEqual([{ kind: 'token.refresh', reason: 'rejected' }])
    expect(transitionDialer(modelIn('ready'), { type: 'tokenWillExpire' }).effects).toEqual([{ kind: 'token.refresh', reason: 'expiring' }])
  })

  test('degraded already warned offline: a second offline is ignored', () => {
    const m = modelIn('degraded', { online: true, warnings: [OFFLINE] })
    expect(transitionDialer(m, { type: 'offline' }).state.online).toBe(false)
    expect(transitionDialer({ ...m, online: false }, { type: 'offline' }).outcome).toBe('ignored')
  })
})

describe('page lifecycle', () => {
  test('pagehide releases the token (when one is held), synchronously; bfcache restore restarts cleanly', () => {
    expect(kinds(transitionDialer(modelIn('ready'), { type: 'pagehide' }).effects)).toEqual(['beacon.releaseToken'])
    expect(transitionDialer(modelIn('starting', { hasCredentials: false }), { type: 'pagehide' }).outcome).toBe('ignored')
    const r = transitionDialer(modelIn('degraded', { warnings: [REGISTRATION_LOST] }), { type: 'pageshowPersisted' })
    expect(r.state.status).toBe('starting')
    expect(r.state.hasCredentials).toBe(false)
    expect(kinds(r.effects)).toEqual(['transport.destroy', 'emit:warningCleared', 'token.refresh'])
  })
})

describe('effects', () => {
  test('page-close order: transport first, beacons last', () => {
    expect(pageCloseOrder({ kind: 'transport.ignore', callRef: 'c' })).toBe(0)
    expect(pageCloseOrder({ kind: 'media.release', callRef: null })).toBe(1)
    expect(pageCloseOrder({ kind: 'beacon.releaseToken' })).toBe(2)
  })

  test('the effect kind list has no duplicates', () => {
    expect(new Set(EFFECT_KINDS).size).toBe(EFFECT_KINDS.length)
  })
})

describe('live test F5: a registration that lapsed with the voice token (a frozen tab)', () => {
  const lapsed = (callLive = false): DialerEvent => ({ type: 'registrationLapsed', callLive })

  test('ready → degraded with registration_lost and an immediate refresh; the device is never destroyed', () => {
    const r = transitionDialer(modelIn('ready', { reregisterPending: true }), lapsed())
    expect(r.state).toMatchObject({ status: 'degraded', registered: false, lapseRecovering: true, reregisterPending: false, warnings: [REGISTRATION_LOST] })
    expect(r.effects).toEqual([
      { kind: 'timer.cancel', scope: 'dialer', name: 'reregister' },
      { kind: 'token.refresh', reason: 'lapsed' },
      { kind: 'emit', target: 'dialer', event: { name: 'warning', warning: REGISTRATION_LOST } },
    ])
    expect(kinds(r.effects)).not.toContain('transport.destroy')
    expect(transitionDialer(modelIn('refreshing'), lapsed()).state.status).toBe('degraded')
  })

  test('one wake (visible + resume + pageshow) recovers once; a warning already up is not raised twice', () => {
    const once = run(modelIn('ready'), [lapsed(), lapsed(), lapsed()])
    expect(once.outcomes).toEqual(['applied', 'ignored', 'ignored'])
    const warned = transitionDialer(modelIn('degraded', { registered: false, warnings: [REGISTRATION_LOST] }), lapsed())
    expect(kinds(warned.effects)).toEqual(['timer.cancel', 'token.refresh'])
    expect(warned.state.lapseRecovering).toBe(true)
  })

  test('a live or ringing call: only a fresh token, the registration and status are left alone', () => {
    const m = modelIn('ready')
    const r = transitionDialer(m, lapsed(true))
    expect(r.state).toBe(m)
    expect(r.effects).toEqual([{ kind: 'token.refresh', reason: 'lapsed' }])
  })

  test('the fresh token registers (not just updateToken); registered → ready, warning cleared, the one re-register unused', () => {
    const { m, effects } = run(modelIn('ready'), [lapsed(), { type: 'credentialsReady' }, { type: 'registered' }])
    expect(kinds(effects)).toEqual(['timer.cancel', 'token.refresh', 'emit:warning', 'transport.register', 'emit:warningCleared'])
    expect(m).toMatchObject({ status: 'ready', registered: true, lapseRecovering: false, reregisterUsed: false, warnings: [] })
    // Afterwards a token refresh is an update again.
    expect(kinds(transitionDialer(m, { type: 'credentialsReady' }).effects)).toEqual(['transport.updateToken'])
  })

  test('the old registration drops during the recovery: register again now, without the re-register timer', () => {
    const r = run(modelIn('ready'), [lapsed(), { type: 'unregistered' }])
    expect(kinds(r.effects).slice(-1)).toEqual(['transport.register'])
    expect(r.m).toMatchObject({ reregisterUsed: false, reregisterPending: false, lapseRecovering: true })
  })

  test('the register itself fails: the ordinary lost-registration path takes over', () => {
    const r = run(modelIn('ready'), [lapsed(), { type: 'registrationFailed' }])
    expect(r.m).toMatchObject({ status: 'degraded', lapseRecovering: false, reregisterUsed: true, reregisterPending: true })
  })

  test('registered while still offline: recovered, stays degraded until online', () => {
    const r = run(modelIn('ready'), [lapsed(), { type: 'offline' }, { type: 'registered' }])
    expect(r.m).toMatchObject({ status: 'degraded', registered: true, lapseRecovering: false, online: false })
  })

  test('ignored before start, while starting, stopped or destroyed', () => {
    for (const s of ['idle', 'starting', 'stopped', 'destroyed'] as const) expect(transitionDialer(modelIn(s), lapsed()).outcome, s).toBe('ignored')
  })
})

describe('live test F7: back online without a registration registers at once', () => {
  test('offline, registration lost, online → register now and drop the pending re-register timer', () => {
    const r = run(modelIn('ready'), [{ type: 'offline' }, { type: 'unregistered' }, { type: 'online' }])
    expect(r.m).toMatchObject({ status: 'degraded', online: true, reregisterPending: false })
    expect(kinds(r.effects).slice(-4)).toEqual(['token.refresh', 'emit:warningCleared', 'timer.cancel', 'transport.register'])
    // Its 'registered' then brings it back to ready.
    expect(transitionDialer(r.m, { type: 'registered' }).state.status).toBe('ready')
  })

  test('still registered, or a lapse recovery running, or a repeated online: no extra register', () => {
    expect(kinds(run(modelIn('ready'), [{ type: 'offline' }, { type: 'online' }]).effects)).not.toContain('transport.register')
    expect(kinds(run(modelIn('ready'), [{ type: 'registrationLapsed', callLive: false }, { type: 'offline' }, { type: 'online' }]).effects)).not.toContain('transport.register')
    expect(kinds(transitionDialer(modelIn('degraded', { registered: false, online: true }), { type: 'online' }).effects)).toEqual(['token.refresh'])
  })
})

describe('the last call ends while online but unregistered: register at once', () => {
  test('degraded + registration_lost, online, unregistered → callsEnded registers now; its registered clears the warning → ready', () => {
    const m = modelIn('degraded', { registered: false, online: true, reregisterUsed: true, reregisterPending: true, warnings: [REGISTRATION_LOST] })
    const r = transitionDialer(m, { type: 'callsEnded' })
    expect(r.outcome).toBe('applied')
    expect(r.state).toMatchObject({ status: 'degraded', reregisterPending: false, registered: false })
    expect(kinds(r.effects)).toEqual(['timer.cancel', 'transport.register'])
    const back = transitionDialer(r.state, { type: 'registered' })
    expect(back.state).toMatchObject({ status: 'ready', registered: true, warnings: [] })
    expect(back.effects).toContainEqual({ kind: 'emit', target: 'dialer', event: { name: 'warningCleared', warning: REGISTRATION_LOST } })
  })

  test('offline, still registered, or a lapse recovery running: callsEnded registers nothing', () => {
    const base = { registered: false, online: true, warnings: [REGISTRATION_LOST] }
    for (const patch of [{ online: false }, { registered: true }, { lapseRecovering: true }]) {
      const m = modelIn('degraded', { ...base, ...patch })
      const r = transitionDialer(m, { type: 'callsEnded' })
      expect(r.outcome, JSON.stringify(patch)).toBe('ignored')
      expect(r.state).toBe(m)
    }
    // Ready/refreshing are registered: nothing to do there.
    expect(transitionDialer(modelIn('ready'), { type: 'callsEnded' }).outcome).toBe('ignored')
    expect(transitionDialer(modelIn('refreshing'), { type: 'callsEnded' }).outcome).toBe('ignored')
  })
})
