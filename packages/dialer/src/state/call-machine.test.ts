import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import {
  CALL_EVENT_SOURCE, CALL_EVENT_TYPES, CALL_TABLE, isStale, startInboundCall, startOutboundCall, transitionCall,
} from './call-machine.js'
import type { CallEvent, CallEventType, CallModel } from './call-machine.js'
import { endTarget, HOLD_DEADLINE_MS, newCallModel, NO_AUDIO_WARNING, reasonFor, RECONNECT_GRACE_MS } from './call-machine.table.js'
import type { Effect } from './effects.js'
import { CALL_STATUSES, project } from './project.js'
import type { CallStatus } from './project.js'

const REF = 'c_0123456789abcdef'
const ids = { callRef: REF }

/** A sample event of each type (ids of the model under test). */
function sample(type: CallEventType, m?: CallModel): CallEvent {
  const id = { callRef: m?.callRef ?? REF }
  switch (type) {
    case 'accept': return { type }
    case 'ignore': return { type }
    case 'hangup': return { type }
    case 'mute': return { type, muted: !(m?.muted ?? false) }
    case 'sendDigits': return { type, digits: '1' }
    case 'ringing': return { type, earlyMedia: true, ...id }
    case 'accepted': return { type, at: 1_000, ...id }
    case 'reconnecting':
    case 'reconnected':
    case 'cancelled':
    case 'rejected':
    case 'transportClosed':
    case 'audioArrived':
    case 'outcomeDeadline':
    case 'audioDeadline':
    case 'holdDeadline':
    case 'closeDeadline':
    case 'acceptDeadline':
    case 'reconnectGrace':
      return { type, ...id }
    case 'disconnected': return { type, cause: 'remote', ...id }
    case 'error': return { type, code: 'call_failed', closed: false, ...id }
    case 'warning': return { type, name: 'high-jitter', ...id }
    case 'warningCleared': return { type, name: 'high-jitter', ...id }
    case 'muted': return { type, muted: !(m?.muted ?? false), ...id }
    case 'prepared': return { type, attemptId: 'att_1', lineId: 'line_1', lineNumber: '+19175550111', contactName: 'Dana', ...id }
    case 'prepareFailed': return { type, error: { code: 'line_not_allowed', retryable: false }, ...id }
    case 'details': return { type, detailsCallId: 'call_9', lineId: 'line_1', lineNumber: '+19175550111', contactName: 'Casey', ...id }
    case 'outcome': return { type, outcome: 'answered_elsewhere', ...id }
    case 'pagehide': return { type }
    case 'teardown': return { type }
  }
}

/** A model in each state, as the machine would have produced it. */
function modelIn(status: CallStatus, direction?: 'inbound' | 'outbound'): CallModel {
  const inbound = direction ? direction === 'inbound' : ['incoming', 'accepting', 'settling'].includes(status)
  const base = inbound
    ? newCallModel({ status, callRef: REF, direction: 'inbound', remoteNumber: '+13475550100', lastPublic: 'ringing', callId: 'call_in_1' })
    : newCallModel({ status, callRef: REF, direction: 'outbound', remoteNumber: '+13475550100', lastPublic: 'connecting', attemptId: status === 'preparing' ? null : 'att_1' })
  const opened = status === 'open' || status === 'reconnecting'
  return {
    ...base,
    opened,
    openedAt: opened ? 500 : null,
    lastPublic: status === 'closed' ? 'closed' : project(status, opened ? 'open' : base.lastPublic),
    pendingReason: status === 'closing' ? 'completed' : null,
    closeReason: status === 'closed' ? 'completed' : null,
  }
}

const closedEmits = (effects: readonly Effect[]) => effects.filter((e) => e.kind === 'emit' && e.target === 'call' && e.event.name === 'closed').length
const kinds = (effects: readonly Effect[]) => effects.map((e) => (e.kind === 'emit' ? `emit:${e.target === 'call' ? e.event.name : e.event.name}` : e.kind))

describe('the table', () => {
  test('covers every (state, event) pair', () => {
    expect(Object.keys(CALL_TABLE).sort()).toEqual([...CALL_STATUSES].sort())
    for (const s of CALL_STATUSES) {
      expect(Object.keys(CALL_TABLE[s]).sort(), s).toEqual([...CALL_EVENT_TYPES].sort())
      for (const t of CALL_EVENT_TYPES) {
        const cell = CALL_TABLE[s][t]
        expect(typeof cell === 'function' || cell === 'ignored' || cell === 'invalid_state', `${s} × ${t}`).toBe(true)
      }
    }
    expect(Object.keys(CALL_EVENT_SOURCE).sort()).toEqual([...CALL_EVENT_TYPES].sort())
  })

  test('only user commands are ever invalid_state; non-user events are ignored, never invalid', () => {
    for (const s of CALL_STATUSES) {
      for (const t of CALL_EVENT_TYPES) {
        if (CALL_TABLE[s][t] === 'invalid_state') expect(CALL_EVENT_SOURCE[t], `${s} × ${t}`).toBe('user')
      }
    }
  })

  test('ignoring changes nothing: every ignored / invalid_state cell returns the same object and no effects', () => {
    let checked = 0
    for (const s of CALL_STATUSES) {
      for (const dir of ['inbound', 'outbound'] as const) {
        const m = modelIn(s, dir)
        for (const t of CALL_EVENT_TYPES) {
          const cell = CALL_TABLE[s][t]
          if (typeof cell === 'function') continue
          const r = transitionCall(m, sample(t, m))
          expect(r.state, `${s} × ${t}`).toBe(m)
          expect(r.effects, `${s} × ${t}`).toHaveLength(0)
          expect(r.outcome).toBe(cell)
          checked += 1
        }
      }
    }
    expect(checked).toBeGreaterThan(300)
  })

  test('a handler that declines (no change) also returns the same object and no effects', () => {
    const open = { ...modelIn('open'), muted: true, warnings: ['high-jitter'], audioSeen: true }
    for (const e of [
      { type: 'mute', muted: true },
      { type: 'muted', muted: true, ...ids },
      { type: 'warning', name: 'high-jitter', ...ids },
      { type: 'audioArrived', ...ids },
      { type: 'audioDeadline', ...ids },
      { type: 'details', detailsCallId: null, lineId: null, lineNumber: null, contactName: null, ...ids },
    ] as CallEvent[]) {
      const r = transitionCall(open, e)
      expect(r.state, e.type).toBe(open)
      expect(r.effects).toHaveLength(0)
      expect(r.outcome).toBe('ignored')
    }
    const plain = modelIn('open')
    expect(transitionCall(plain, { type: 'warningCleared', name: 'nope', ...ids }).outcome).toBe('ignored')
    expect(transitionCall({ ...plain, warnings: [NO_AUDIO_WARNING] }, { type: 'audioDeadline', ...ids }).outcome).toBe('ignored')
  })

  test('every handler cell runs on a sample event without throwing', () => {
    for (const s of CALL_STATUSES) {
      for (const dir of ['inbound', 'outbound'] as const) {
        const m = modelIn(s, dir)
        for (const t of CALL_EVENT_TYPES) {
          if (typeof CALL_TABLE[s][t] !== 'function') continue
          const r = transitionCall(m, sample(t, m))
          expect(['applied', 'ignored']).toContain(r.outcome)
        }
      }
    }
  })
})

describe('guarantees', () => {
  test('accepted only on → open from connecting / ringing / accepting; reconnected only on reconnecting → open', () => {
    for (const s of CALL_STATUSES) {
      for (const dir of ['inbound', 'outbound'] as const) {
        const m = modelIn(s, dir)
        for (const t of CALL_EVENT_TYPES) {
          const r = transitionCall(m, sample(t, m))
          const names = kinds(r.effects)
          if (names.includes('emit:accepted')) {
            expect(['connecting', 'ringing', 'accepting'], `${s} × ${t}`).toContain(s)
            expect(r.state.status).toBe('open')
          }
          if (names.includes('emit:reconnected')) {
            expect(s).toBe('reconnecting')
            expect(r.state.status).toBe('open')
          }
        }
      }
    }
  })

  test('B4: an error never ends an answered call unless the transport says it closed it', () => {
    for (const s of ['open', 'reconnecting'] as const) {
      const m = modelIn(s)
      const r = transitionCall(m, { type: 'error', code: 'call_failed', closed: false, ...ids })
      expect(r.state).toBe(m)
      expect(kinds(r.effects)).toEqual(['emit:error'])
      const closed = transitionCall(m, { type: 'error', code: 'connection_failed', closed: true, ...ids })
      expect(closed.state.status).toBe('closed')
      expect(closed.state.closeReason).toBe('failed')
      expect(closedEmits(closed.effects)).toBe(1)
    }
  })

  test('a ringing inbound call is never rejected: hangup and ignore both ignore locally', () => {
    for (const cmd of ['hangup', 'ignore'] as const) {
      const r = transitionCall(modelIn('incoming'), { type: cmd })
      expect(kinds(r.effects)).toContain('transport.ignore')
      expect(kinds(r.effects)).not.toContain('transport.disconnect')
      expect(r.state.closeReason).toBe('rejected')
    }
  })

  test('closed is emitted exactly once with exactly one reason (property test over random event sequences)', () => {
    const eventArb = fc.constantFrom(...CALL_EVENT_TYPES).chain((t) => fc.record({
      t: fc.constant(t),
      stale: fc.boolean(),
      cause: fc.constantFrom('remote', 'busy', 'no_answer', 'failed' as const),
      closedFlag: fc.boolean(),
      outcome: fc.constantFrom('answered_elsewhere', 'missed', 'cancelled', 'ringing', 'unknown' as const),
    }))
    fc.assert(fc.property(fc.boolean(), fc.boolean(), fc.array(eventArb, { maxLength: 40 }), (inbound, withCallId, events) => {
      let m = inbound
        ? startInboundCall({ callRef: REF, from: '+13475550100', callId: withCallId ? 'call_1' : null }).state
        : startOutboundCall({ callRef: REF, to: '+13475550100', lineId: null, idempotencyKey: 'k' }).state
      let closes = 0
      let reasons = 0
      for (const ev of events) {
        let e = sample(ev.t, m)
        if (e.type === 'disconnected') e = { ...e, cause: ev.cause, code: ev.cause === 'failed' ? 'call_failed' : undefined }
        if (e.type === 'error') e = { ...e, closed: ev.closedFlag }
        if (e.type === 'outcome') e = { ...e, outcome: ev.outcome }
        if (ev.stale && 'callRef' in e) e = { ...e, callRef: 'c_ffffffffffffffff' }
        const before = m
        const r = transitionCall(m, e)
        if (r.outcome !== 'applied') expect(r.state).toBe(before)
        closes += closedEmits(r.effects)
        m = r.state
        if (before.status === 'closed') expect(r.effects).toHaveLength(0)
      }
      if (m.closeReason) reasons += 1
      expect(closes).toBe(m.status === 'closed' ? 1 : 0)
      expect(reasons).toBe(m.status === 'closed' ? 1 : 0)
    }), { numRuns: 3000, seed: 20261128 })
  })
})

describe('stale events are dropped, one test per source', () => {
  const current = { ...modelIn('open'), callId: 'call_new', attemptId: 'att_new' }
  test.each([
    ['backend', { type: 'details', detailsCallId: 'x', lineId: 'l', lineNumber: 'n', contactName: 'old', callRef: 'c_old0000000000000' }],
    ['backend (same call, earlier attempt)', { type: 'outcome', outcome: 'missed', callRef: REF, attemptId: 'att_old' }],
    ['timer', { type: 'audioDeadline', callRef: 'c_old0000000000000' }],
    ['transport', { type: 'disconnected', cause: 'remote', callRef: REF, callId: 'call_old' }],
  ] as [string, CallEvent][])('%s', (_source, e) => {
    expect(isStale(current, e)).toBe(true)
    const r = transitionCall(current, e)
    expect(r.outcome).toBe('stale')
    expect(r.state).toBe(current)
    expect(r.effects).toHaveLength(0)
  })

  test('user commands are never stale', () => {
    expect(isStale(current, { type: 'hangup' })).toBe(false)
  })

  test('matching ids pass', () => {
    expect(isStale(current, { type: 'reconnecting', callRef: REF, callId: 'call_new', attemptId: 'att_new' })).toBe(false)
  })
})

/** Runs events from a model; returns the final model and every effect, in order. */
function run(m: CallModel, events: CallEvent[]): { m: CallModel; effects: Effect[]; outcomes: string[] } {
  const effects: Effect[] = []
  const outcomes: string[] = []
  for (const e of events) {
    const r = transitionCall(m, e)
    outcomes.push(r.outcome)
    effects.push(...r.effects)
    m = r.state
  }
  return { m, effects, outcomes }
}

describe('named races (plan §6A)', () => {
  const outbound = () => startOutboundCall({ callRef: REF, to: '+13475550100', lineId: null, idempotencyKey: 'k' }).state
  const prepared: CallEvent = { type: 'prepared', attemptId: 'att_1', lineId: 'line_1', lineNumber: '+1', contactName: null, callRef: REF }

  test('1. hangup while preparing; prepared arrives after → never connect, one closed (cancelled)', () => {
    const r = run(outbound(), [{ type: 'hangup' }, prepared])
    expect(kinds(r.effects)).not.toContain('transport.connect')
    expect(closedEmits(r.effects)).toBe(1)
    expect(r.m.closeReason).toBe('cancelled')
    expect(r.outcomes[1]).toBe('ignored')
  })

  test('2. hangup while connecting; accepted arrives after → one disconnect, one closed, late accepted ignored', () => {
    const r = run(outbound(), [prepared, { type: 'hangup' }, { type: 'accepted', at: 1, callRef: REF }, { type: 'disconnected', cause: 'remote', callRef: REF }])
    expect(kinds(r.effects).filter((k) => k === 'transport.disconnect')).toHaveLength(1)
    expect(closedEmits(r.effects)).toBe(1)
    expect(r.outcomes[2]).toBe('ignored')
    expect(r.m.closeReason).toBe('cancelled')
  })

  test('3. remote disconnected while reconnecting → one closed with the remote reason', () => {
    const ok = run(modelIn('reconnecting'), [{ type: 'disconnected', cause: 'remote', callRef: REF }])
    expect(ok.m.closeReason).toBe('completed')
    expect(closedEmits(ok.effects)).toBe(1)
    const failed = run(modelIn('reconnecting'), [{ type: 'disconnected', cause: 'failed', code: 'connection_failed', callRef: REF }])
    expect(failed.m.closeReason).toBe('failed')
    expect(failed.m.closeError).toEqual({ code: 'connection_failed', retryable: true })
  })

  test('4. reconnected after a local hangup → ignored, reference-equal', () => {
    const closing = transitionCall(modelIn('reconnecting'), { type: 'hangup' }).state
    expect(closing.status).toBe('closing')
    const r = transitionCall(closing, { type: 'reconnected', callRef: REF })
    expect(r.state).toBe(closing)
    const closed = transitionCall(closing, { type: 'disconnected', cause: 'remote', callRef: REF }).state
    expect(transitionCall(closed, { type: 'reconnected', callRef: REF }).state).toBe(closed)
  })

  test('5a. accept vs caller cancelled: cancelled wins → one closed, no backend.answered', () => {
    const r = run(modelIn('incoming'), [{ type: 'accept' }, { type: 'cancelled', callRef: REF }, { type: 'accepted', at: 2, callRef: REF }, { type: 'outcome', outcome: 'cancelled', callRef: REF }])
    expect(kinds(r.effects)).not.toContain('backend.answered')
    expect(closedEmits(r.effects)).toBe(1)
    expect(r.m.closeReason).toBe('cancelled')
  })

  test('5b. accept vs caller cancelled: accept wins → cancelled ignored, the call proceeds', () => {
    const r = run(modelIn('incoming'), [{ type: 'accept' }, { type: 'accepted', at: 2, callRef: REF }, { type: 'cancelled', callRef: REF }])
    expect(kinds(r.effects)).toContain('backend.answered')
    expect(r.outcomes[2]).toBe('ignored')
    expect(r.m.status).toBe('open')
    expect(closedEmits(r.effects)).toBe(0)
  })

  test('6. double accept → invalid_state; double hangup → no-op; no duplicate effects', () => {
    const r = run(modelIn('incoming'), [{ type: 'accept' }, { type: 'accept' }])
    expect(r.outcomes).toEqual(['applied', 'invalid_state'])
    expect(kinds(r.effects).filter((k) => k === 'transport.accept')).toHaveLength(1)
    const h = run(modelIn('open'), [{ type: 'hangup' }, { type: 'hangup' }])
    expect(h.outcomes).toEqual(['applied', 'ignored'])
    expect(kinds(h.effects).filter((k) => k === 'transport.disconnect')).toHaveLength(1)
    expect(kinds(h.effects).filter((k) => k === 'backend.end')).toHaveLength(1)
  })

  test('7. transport error after closed → ignored', () => {
    const closed = modelIn('closed')
    expect(transitionCall(closed, { type: 'error', code: 'call_failed', closed: true, callRef: REF }).state).toBe(closed)
  })

  test('8. #457 outcome after its 3 s deadline fired → ignored; the deadline reason stands', () => {
    const settling = transitionCall(modelIn('incoming'), { type: 'cancelled', callRef: REF })
    expect(settling.state.status).toBe('settling')
    expect(settling.effects).toContainEqual({ kind: 'timer.start', scope: REF, name: 'outcomeDeadline', ms: 3_000, jitter: false })
    const r = run(settling.state, [{ type: 'outcomeDeadline', callRef: REF }, { type: 'outcome', outcome: 'answered_elsewhere', callRef: REF }])
    expect(r.m.closeReason).toBe('not_answered_here')
    expect(r.outcomes[1]).toBe('ignored')
  })

  test('9. pagehide in every state: the plan\'s effects, synchronously, one closed', () => {
    const expected: Record<CallStatus, string[]> = {
      preparing: [],
      connecting: ['transport.disconnect', 'beacon.end'],
      ringing: ['transport.disconnect', 'beacon.end'],
      open: ['beacon.end'],
      reconnecting: ['beacon.end'],
      incoming: ['transport.ignore'],
      accepting: ['transport.disconnect'],
      settling: ['transport.ignore'],
      closing: ['beacon.end'],
      closed: [],
    }
    for (const s of CALL_STATUSES) {
      const m = s === 'closing' ? { ...modelIn('closing'), endRequested: true, opened: true } : modelIn(s)
      const r = transitionCall(m, { type: 'pagehide' })
      const io = kinds(r.effects).filter((k) => k.startsWith('transport.') || k.startsWith('beacon.'))
      expect(io, s).toEqual(expected[s])
      expect(closedEmits(r.effects), s).toBe(s === 'closed' ? 0 : 1)
      expect(r.state.status).toBe('closed')
    }
  })

  test('R7-1. teardown (destroy) in every state: like pagehide, but a ringing call is not ignored again (the dialer row did)', () => {
    for (const s of CALL_STATUSES) {
      const m = s === 'closing' ? { ...modelIn('closing'), endRequested: true, opened: true } : modelIn(s)
      const t = transitionCall(m, { type: 'teardown' })
      const p = transitionCall(m, { type: 'pagehide' })
      const io = kinds(t.effects).filter((k) => k.startsWith('transport.') || k.startsWith('beacon.'))
      if (s === 'incoming' || s === 'settling') expect(io, s).toEqual([])
      else expect(kinds(t.effects), s).toEqual(kinds(p.effects))
      expect(closedEmits(t.effects), s).toBe(s === 'closed' ? 0 : 1)
      expect(t.state.status).toBe('closed')
    }
    expect(transitionCall(modelIn('incoming'), { type: 'teardown' }).state.closeReason).toBe('not_answered_here')
  })

  test('review 5: accepting has a deadline; the answer cancels it', () => {
    const acc = transitionCall(modelIn('incoming'), { type: 'accept' })
    expect(acc.effects).toContainEqual({ kind: 'timer.start', scope: REF, name: 'acceptDeadline', ms: 15_000, jitter: false })
    const late = transitionCall(acc.state, { type: 'acceptDeadline', callRef: REF })
    expect(late.state.closeError?.code).toBe('connection_failed')
    expect(kinds(late.effects)).toContain('transport.disconnect')
    const answered = transitionCall(acc.state, { type: 'accepted', at: 1, callRef: REF })
    expect(answered.effects[0]).toEqual({ kind: 'timer.cancel', scope: REF, name: 'acceptDeadline' })
  })

  test('10. mute() / sendDigits() outside open → invalid_state, no effect', () => {
    for (const s of CALL_STATUSES) {
      if (s === 'open') continue
      for (const e of [{ type: 'mute', muted: true }, { type: 'sendDigits', digits: '1' }] as CallEvent[]) {
        const m = modelIn(s)
        const r = transitionCall(m, e)
        expect(r.outcome, `${s} ${e.type}`).toBe('invalid_state')
        expect(r.state).toBe(m)
      }
    }
    expect(kinds(transitionCall(modelIn('open'), { type: 'sendDigits', digits: '12#' }).effects)).toEqual(['transport.digits'])
  })
})

describe('flows', () => {
  test('outbound: preparing → connecting → ringing (details by attempt) → open → mute echo → closed completed', () => {
    const start = startOutboundCall({ callRef: REF, to: '+13475550100', lineId: 'line_2', idempotencyKey: 'k' })
    expect(kinds(start.effects)).toEqual(['backend.prepare', 'emit:state'])
    const r = run(start.state, [
      { type: 'prepared', attemptId: 'att_1', lineId: 'line_2', lineNumber: '+1', contactName: 'Dana', callRef: REF },
      { type: 'ringing', earlyMedia: false, callRef: REF },
      { type: 'details', detailsCallId: 'call_out', lineId: null, lineNumber: null, contactName: null, callRef: REF, attemptId: 'att_1' },
      { type: 'accepted', at: 10, callRef: REF },
      { type: 'mute', muted: true },
      { type: 'muted', muted: true, callRef: REF },
      { type: 'audioArrived', callRef: REF },
      { type: 'hangup' },
      { type: 'disconnected', cause: 'remote', callRef: REF },
    ])
    expect(r.m.callId).toBe('call_out')
    expect(r.m.closeReason).toBe('completed')
    expect(kinds(r.effects)).toEqual([
      'transport.connect',
      'emit:state', 'backend.callDetails',
      'emit:state', 'emit:accepted', 'timer.start',
      'transport.mute',
      'emit:mute',
      'timer.cancel',
      // hangup while open: closing keeps the public state, so no state event yet
      'transport.disconnect', 'backend.end', 'timer.start',
      'timer.cancel', 'media.release', 'emit:state', 'emit:closed',
    ])
  })

  test('outbound busy / no answer / callee gone / cancel / transport closed / stuck error', () => {
    const connecting = modelIn('connecting')
    expect(transitionCall(connecting, { type: 'disconnected', cause: 'busy', callRef: REF }).state.closeReason).toBe('busy')
    expect(transitionCall(connecting, { type: 'disconnected', cause: 'no_answer', callRef: REF }).state.closeReason).toBe('no_answer')
    expect(transitionCall(connecting, { type: 'disconnected', cause: 'remote', callRef: REF }).state.closeReason).toBe('no_answer')
    expect(transitionCall(modelIn('ringing'), { type: 'cancelled', callRef: REF }).state.closeReason).toBe('no_answer')
    const tc = transitionCall(connecting, { type: 'transportClosed', callRef: REF })
    expect(tc.state.closeError?.code).toBe('connection_failed')
    expect(kinds(tc.effects)).toContain('backend.end')
    const stuck = transitionCall(connecting, { type: 'error', code: 'microphone_unavailable', closed: false, callRef: REF })
    expect(kinds(stuck.effects)).toContain('transport.disconnect')
    expect(stuck.state.closeReason).toBe('failed')
    const gone = transitionCall(connecting, { type: 'error', code: 'call_failed', closed: true, callRef: REF })
    expect(kinds(gone.effects)).not.toContain('transport.disconnect')
  })

  test('prepare refused → closed failed with that error, emitted once', () => {
    const r = transitionCall(startOutboundCall({ callRef: REF, to: '+1', lineId: null, idempotencyKey: 'k' }).state, sample('prepareFailed'))
    expect(r.state.closeError).toEqual({ code: 'line_not_allowed', retryable: false })
    expect(kinds(r.effects)).toEqual(['emit:error', 'media.release', 'emit:state', 'emit:closed'])
  })

  test('reconnecting: hold deadline closes failed (connection_failed) once; reconnected cancels it', () => {
    const rec = transitionCall(modelIn('open'), { type: 'reconnecting', callRef: REF })
    expect(rec.effects).toContainEqual({ kind: 'timer.start', scope: REF, name: 'holdDeadline', ms: HOLD_DEADLINE_MS, jitter: false })
    const dead = transitionCall(rec.state, { type: 'holdDeadline', callRef: REF })
    expect(dead.state.closeError?.code).toBe('connection_failed')
    expect(kinds(dead.effects)).toContain('transport.disconnect')
    const back = transitionCall(rec.state, { type: 'reconnected', callRef: REF })
    expect(back.effects[0]).toEqual({ kind: 'timer.cancel', scope: REF, name: 'holdDeadline' })
  })

  test('F7: a reconnect shorter than RECONNECT_GRACE_MS shows nothing; a longer one shows reconnecting → reconnected once', () => {
    const blip = transitionCall(modelIn('open'), { type: 'reconnecting', callRef: REF })
    expect(blip.state).toMatchObject({ status: 'reconnecting', lastPublic: 'open' })
    expect(blip.effects).toEqual([
      { kind: 'timer.start', scope: REF, name: 'holdDeadline', ms: HOLD_DEADLINE_MS, jitter: false },
      { kind: 'timer.start', scope: REF, name: 'reconnectGrace', ms: RECONNECT_GRACE_MS, jitter: false },
    ])
    const quiet = transitionCall(blip.state, { type: 'reconnected', callRef: REF })
    expect(quiet.state).toMatchObject({ status: 'open', lastPublic: 'open' })
    expect(quiet.effects).toEqual([{ kind: 'timer.cancel', scope: REF, name: 'holdDeadline' }, { kind: 'timer.cancel', scope: REF, name: 'reconnectGrace' }])
    const shown = run(blip.state, [{ type: 'reconnectGrace', callRef: REF }, { type: 'reconnectGrace', callRef: REF }, { type: 'reconnected', callRef: REF }])
    expect(shown.outcomes).toEqual(['applied', 'ignored', 'applied'])
    expect(kinds(shown.effects)).toEqual(['emit:state', 'emit:reconnecting', 'timer.cancel', 'emit:state', 'emit:reconnected'])
    // A late grace timer after the blip ended is ignored; a hang-up during a hidden blip closes as usual.
    expect(transitionCall(quiet.state, { type: 'reconnectGrace', callRef: REF }).outcome).toBe('ignored')
    expect(transitionCall(blip.state, { type: 'hangup' }).state.status).toBe('closing')
  })

  test('no audio after open → one no_audio warning', () => {
    const r = transitionCall(modelIn('open'), { type: 'audioDeadline', callRef: REF })
    expect(r.state.warnings).toEqual([NO_AUDIO_WARNING])
    expect(transitionCall(r.state, { type: 'audioDeadline', callRef: REF }).outcome).toBe('ignored')
  })

  test('inbound: incoming (details) → accepting → open (answered) → caller hangs up → completed', () => {
    const start = startInboundCall({ callRef: REF, from: '+13475550100', callId: 'call_in_1' })
    expect(kinds(start.effects)).toEqual(['emit:state', 'backend.callDetails'])
    expect(kinds(startInboundCall({ callRef: REF, from: '+1', callId: null }).effects)).toEqual(['emit:state'])
    const r = run(start.state, [
      { type: 'details', detailsCallId: 'call_in_1', lineId: 'line_1', lineNumber: '+1', contactName: 'Casey', callRef: REF, callId: 'call_in_1' },
      { type: 'accept' },
      { type: 'accepted', at: 5, callRef: REF },
      { type: 'disconnected', cause: 'remote', callRef: REF },
    ])
    expect(r.m.contactName).toBe('Casey')
    expect(r.m.closeReason).toBe('completed')
    expect(kinds(r.effects)).toContain('backend.answered')
    expect(kinds(r.effects).filter((k) => k === 'backend.end')).toHaveLength(1)
  })

  test('inbound ring ends without an answer here', () => {
    expect(transitionCall(modelIn('incoming'), { type: 'rejected', callRef: REF }).state.closeReason).toBe('not_answered_here')
    expect(transitionCall(modelIn('incoming'), { type: 'transportClosed', callRef: REF }).state.closeReason).toBe('not_answered_here')
    const noId = { ...modelIn('incoming'), callId: null }
    expect(transitionCall(noId, { type: 'cancelled', callRef: REF }).state.closeReason).toBe('not_answered_here')
    for (const outcome of ['answered_elsewhere', 'missed', 'cancelled', 'ringing', 'unknown'] as const) {
      const settling = transitionCall(modelIn('incoming'), { type: 'cancelled', callRef: REF }).state
      const want = outcome === 'ringing' || outcome === 'unknown' ? 'not_answered_here' : outcome
      expect(transitionCall(settling, { type: 'outcome', outcome, callRef: REF }).state.closeReason).toBe(want)
    }
    // An inbound call never answered here never sends /calls/end (it would end the winner's call).
    for (const e of [sample('rejected'), sample('cancelled'), sample('disconnected'), { type: 'pagehide' } as CallEvent]) {
      expect(kinds(transitionCall(modelIn('incoming'), e).effects)).not.toContain('backend.end')
    }
  })

  test('accepting: hangup closes rejected after the transport confirms; failures', () => {
    const closing = transitionCall(modelIn('accepting'), { type: 'hangup' })
    expect(kinds(closing.effects)).toEqual(['transport.disconnect', 'timer.start'])
    expect(transitionCall(closing.state, { type: 'closeDeadline', callRef: REF }).state.closeReason).toBe('rejected')
    expect(transitionCall(modelIn('accepting'), { type: 'disconnected', cause: 'failed', code: 'microphone_unavailable', callRef: REF }).state.closeError?.code).toBe('microphone_unavailable')
    expect(transitionCall(modelIn('accepting'), { type: 'disconnected', cause: 'remote', callRef: REF }).state.closeReason).toBe('not_answered_here')
    expect(transitionCall(modelIn('accepting'), { type: 'transportClosed', callRef: REF }).state.closeError?.code).toBe('connection_failed')
  })

  test('closing: every way out keeps the pending reason; pagehide beacons only an end already asked for', () => {
    for (const e of [sample('disconnected'), sample('cancelled'), sample('rejected'), sample('transportClosed'), sample('closeDeadline')]) {
      const r = transitionCall({ ...modelIn('closing'), pendingReason: 'cancelled' }, e)
      expect(r.state.closeReason, e.type).toBe('cancelled')
    }
    expect(transitionCall({ ...modelIn('closing'), pendingReason: null }, sample('closeDeadline')).state.closeReason).toBe('completed')
    expect(transitionCall({ ...modelIn('closing'), pendingReason: null }, sample('disconnected')).state.closeReason).toBe('completed')
    expect(transitionCall({ ...modelIn('closing'), pendingReason: null }, { type: 'pagehide' }).state.closeReason).toBe('completed')
    expect(kinds(transitionCall({ ...modelIn('closing'), endRequested: false }, { type: 'pagehide' }).effects)).not.toContain('beacon.end')
  })

  test('details fill only what changed; a known call id is never replaced', () => {
    const m = { ...modelIn('incoming'), callId: 'call_A', lineId: 'line_1', lineNumber: '+1', contactName: 'X' }
    const r = transitionCall(m, { type: 'details', detailsCallId: 'call_B', lineId: 'line_9', lineNumber: '+9', contactName: 'Y', callRef: REF })
    expect(r.state.callId).toBe('call_A')
    expect([r.state.lineId, r.state.lineNumber, r.state.contactName]).toEqual(['line_9', '+9', 'Y'])
  })

  test('warnings: raised once, cleared once', () => {
    const r = run(modelIn('connecting'), [sample('warning'), sample('warning'), sample('warningCleared'), sample('warningCleared')])
    expect(r.outcomes).toEqual(['applied', 'ignored', 'applied', 'ignored'])
  })

  test('endTarget and reasonFor', () => {
    expect(endTarget({ ...modelIn('open'), callId: null, attemptId: 'att_1' })).toEqual({ attemptId: 'att_1' })
    // Backend #165: {call_id} ends inbound calls only, so an outbound call ends by its attempt even once its id is known.
    expect(endTarget({ ...modelIn('open'), callId: 'call_out', attemptId: 'att_1' })).toEqual({ attemptId: 'att_1' })
    expect(endTarget({ ...modelIn('open', 'inbound'), callId: 'call_in' })).toEqual({ callId: 'call_in' })
    expect(endTarget({ ...modelIn('open', 'inbound'), callId: null })).toBeNull()
    expect(reasonFor(modelIn('open'), 'failed')).toEqual({ reason: 'failed', error: { code: 'call_failed', retryable: true } })
    expect(reasonFor(modelIn('open'), 'busy').reason).toBe('completed')
    expect(reasonFor(modelIn('incoming'), 'remote').reason).toBe('not_answered_here')
  })

  test('backend.end only once even across two ways out, and never without a target', () => {
    const r = run(modelIn('open'), [{ type: 'hangup' }, { type: 'disconnected', cause: 'remote', callRef: REF }])
    expect(kinds(r.effects).filter((k) => k === 'backend.end')).toHaveLength(1)
    const noTarget = { ...modelIn('connecting'), attemptId: null }
    expect(kinds(transitionCall(noTarget, sample('disconnected')).effects)).not.toContain('backend.end')
    expect(kinds(transitionCall(noTarget, { type: 'pagehide' }).effects)).not.toContain('beacon.end')
  })
})

describe('projection', () => {
  test.each([
    ['preparing', 'connecting'], ['connecting', 'connecting'], ['ringing', 'ringing'], ['incoming', 'ringing'],
    ['accepting', 'ringing'], ['open', 'open'], ['reconnecting', 'reconnecting'], ['closed', 'closed'],
  ] as const)('%s → %s', (s, want) => {
    expect(project(s, 'open')).toBe(want)
  })
  test('settling / closing keep the last public state', () => {
    expect(project('settling', 'ringing')).toBe('ringing')
    expect(project('closing', 'reconnecting')).toBe('reconnecting')
  })
})
