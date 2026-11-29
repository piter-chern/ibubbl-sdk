// The dialer UI: everything reads useDialer()/useCall() and sends commands to
// the Dialer or the Call. It shows start() and enableAudio() from clicks, the
// "Calling from" picker preselected by conversationLineFor(), inbound
// answer/ignore, mute/unmute, microphone and speaker switching, and a clean
// hang-up.

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { CallLimitReachedError, DialerError } from '@ibubbl/dialer'
import type { AudioDevices, Call, Dialer, DialerSnapshot } from '@ibubbl/dialer'
import { useCall, useDialer } from '@ibubbl/dialer-react'

function describe(err: unknown): string {
  if (err instanceof CallLimitReachedError) {
    const when = err.retryAt ? `after ${new Date(err.retryAt).toLocaleTimeString()}` : err.retryInS !== null ? `in ${err.retryInS} s` : 'later'
    return `A calling limit is reached (${err.limit ?? 'limit'}). Try again ${when}.`
  }
  if (err instanceof DialerError) return `${err.code}: ${err.message}`
  return err instanceof Error ? err.message : String(err)
}

type Log = (text: string) => void

export function App() {
  const { dialer, snapshot, activeCall, incomingCalls } = useDialer()
  const [error, setError] = useState<string | null>(null)
  const [lines, setLines] = useState<string[]>([])
  const log = useCallback<Log>((text) => {
    setLines((prev) => [`${new Date().toLocaleTimeString()} ${text}`, ...prev].slice(0, 200))
  }, [])
  const fail = useCallback((err: unknown) => {
    setError(describe(err))
    log(`error ${describe(err)}`)
  }, [log])

  // Dialer-level events for the log. The provider owns the Dialer, so these
  // listeners go away with it.
  useEffect(() => {
    if (!dialer) return
    const offs = [
      dialer.on('audio', ({ playable }) => log(`audio playable: ${playable}`)),
      dialer.on('warning', (w) => log(`warning ${w}`)),
      dialer.on('warningCleared', (w) => log(`warning cleared ${w}`)),
      dialer.on('error', fail),
      dialer.on('incoming', (call) => log(`incoming from ${call.remoteNumber}`)),
      dialer.on('limitReached', ({ error: e }) => log(`limit reached${e ? `: ${describe(e)}` : ''}`)),
      dialer.on('tokenRefreshFailed', ({ error: e, retryInMs }) => log(`token refresh failed (${e.code}); retry in ${retryInMs ?? '?'} ms`)),
    ]
    return () => offs.forEach((off) => off())
  }, [dialer, log, fail])

  // null on the first render: the provider creates the Dialer in an effect.
  if (!dialer || !snapshot) return <p>Loading…</p>

  return (
    <main>
      <h1>iBubbl dialer <small>React</small></h1>
      <StatusPanel dialer={dialer} snapshot={snapshot} onError={fail} clearError={() => setError(null)} log={log} />
      {error && <p className="error" role="alert">{error}</p>}
      {snapshot.isReady && !activeCall && <Outbound dialer={dialer} snapshot={snapshot} onError={fail} log={log} />}
      {incomingCalls.length > 0 && (
        <section>
          <h2>Ringing</h2>
          <ul>{incomingCalls.map((call) => <IncomingCall key={call.getSnapshot().ref} call={call} onError={fail} />)}</ul>
        </section>
      )}
      {activeCall && <ActiveCall key={activeCall.getSnapshot().ref} call={activeCall} log={log} />}
      <Elsewhere snapshot={snapshot} />
      {snapshot.isReady && <Devices dialer={dialer} onError={fail} log={log} />}
      <section>
        <h2>Log</h2>
        <ol className="log">{lines.map((l, i) => <li key={lines.length - i}>{l}</li>)}</ol>
      </section>
    </main>
  )
}

function StatusPanel({ dialer, snapshot, onError, clearError, log }: {
  dialer: Dialer; snapshot: DialerSnapshot; onError: (e: unknown) => void; clearError: () => void; log: Log
}) {
  const [starting, setStarting] = useState(false)
  const canStart = snapshot.status === 'idle' || snapshot.status === 'stopped'

  // start() from the click: it asks for the microphone and unlocks audio inside it.
  const start = async () => {
    clearError()
    setStarting(true)
    try {
      await dialer.start()
      log('ready')
    } catch (err) {
      onError(err)
    } finally {
      setStarting(false)
    }
  }

  return (
    <section>
      <p>Status: <strong>{snapshot.status}</strong></p>
      {canStart && <button type="button" disabled={starting} onClick={() => void start()}>Go online</button>}
      {snapshot.isReady && !snapshot.audioPlayable && (
        // The ringtone is silent until the browser allows audio; enableAudio() needs a click.
        <button type="button" onClick={() => void dialer.enableAudio().then((ok) => log(`enableAudio → audio playable: ${ok}`))}>
          Enable sound
        </button>
      )}
      {snapshot.warnings.length > 0 && <ul className="warnings">{snapshot.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
    </section>
  )
}

function Outbound({ dialer, snapshot, onError, log }: { dialer: Dialer; snapshot: DialerSnapshot; onError: (e: unknown) => void; log: Log }) {
  const [number, setNumber] = useState('')
  const [lineId, setLineId] = useState(snapshot.defaultLineId ?? snapshot.lines[0]?.id ?? '')
  const [hint, setHint] = useState('')
  const [placing, setPlacing] = useState(false)
  // true from a number change until its preview answers: Call waits for it, so
  // the rep sees the line the call will use before placing it.
  const [previewing, setPreviewing] = useState(false)
  // true once the rep picks a line by hand. Only then does call() get a lineId:
  // otherwise iBubbl picks the line itself (the conversation's line when it can).
  const userPicked = useRef(false)

  // Preselect the line a call to this number would use (conversationLineFor
  // writes nothing): calling from the conversation's line keeps the contact's
  // thread on one number. Every number change runs a new preview; an answer for
  // an older number, or one that lands after a manual pick, is dropped.
  useEffect(() => {
    userPicked.current = false
    setHint('')
    const wanted = number.replace(/\D/g, '').length >= 7
    setPreviewing(wanted)
    if (!wanted) return
    let current = true
    const settle = (apply: () => void) => {
      if (!current || userPicked.current) return
      apply()
      setPreviewing(false)
    }
    const timer = setTimeout(() => {
      dialer.conversationLineFor(number).then((preview) => settle(() => {
        const id = preview.line?.id
        if (id && dialer.getSnapshot().lines.some((l) => l.id === id)) setLineId(id)
        if (preview.reason === 'line_not_allowed') setHint('This contact\'s conversation is on a line this page may not use: pick a line.')
        else if (preview.reason === 'line_unusable') setHint('This contact\'s conversation line can\'t call right now: pick another line.')
        else if (preview.conversationLine && id === preview.conversationLine.id) setHint('Preselected: the line this contact\'s conversation is on.')
        else if (id) setHint('Preselected: the line a call would use.')
      }), (err: unknown) => settle(() => {
        // A failed preview doesn't block the call: call() reports its own error.
        if (!(err instanceof DialerError && err.code === 'invalid_number')) log(`line preview failed: ${describe(err)}`)
      }))
    }, 300)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [dialer, number, log])

  // A manual pick wins: a preview still on its way is dropped, and Call stops waiting.
  const pickLine = (id: string) => {
    userPicked.current = true
    setLineId(id)
    setHint('')
    setPreviewing(false)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setPlacing(true)
    try {
      const call = await dialer.call(number, userPicked.current && lineId ? { lineId } : {})
      log(`calling ${call.remoteNumber}`)
    } catch (err) {
      onError(err) // line_not_allowed, number_suppressed, CallLimitReachedError…
    } finally {
      setPlacing(false)
    }
  }

  return (
    <section>
      <h2>Call</h2>
      <form onSubmit={(e) => void submit(e)}>
        <label>Number <input type="tel" autoComplete="off" placeholder="+1 347 555 0100" required value={number} onChange={(e) => setNumber(e.target.value)} /></label>
        <label>
          Calling from{' '}
          <select value={lineId} onChange={(e) => pickLine(e.target.value)}>
            {snapshot.lines.map((l) => <option key={l.id} value={l.id}>{l.number}</option>)}
          </select>
        </label>
        {hint && <p className="hint">{hint}</p>}
        <button type="submit" disabled={placing || previewing}>Call</button>
      </form>
    </section>
  )
}

function IncomingCall({ call, onError }: { call: Call; onError: (e: unknown) => void }) {
  const snap = useCall(call)
  if (!snap) return null
  const who = snap.contactName ? `${snap.contactName} (${snap.remoteNumber})` : snap.remoteNumber
  return (
    <li>
      {who}{snap.lineNumber ? ` → ${snap.lineNumber}` : ''}{' '}
      <button type="button" onClick={() => { try { call.accept() } catch (err) { onError(err) } }}>Answer</button>
      {/* Ignore stops the ring here only; it keeps ringing for the others. */}
      <button type="button" onClick={() => call.ignore()}>Ignore</button>
    </li>
  )
}

function ActiveCall({ call, log }: { call: Call; log: Log }) {
  const snap = useCall(call)

  useEffect(() => {
    const offs = [
      call.on('state', (state) => log(`call ${call.remoteNumber}: ${state}`)),
      call.on('mute', (muted) => log(`call ${call.remoteNumber}: ${muted ? 'muted' : 'unmuted'}`)),
      call.on('warning', (w) => log(`call warning ${w}`)),
      call.on('error', (err) => log(`call error ${describe(err)}`)),
      call.on('closed', ({ reason, error, durationS }) => {
        log(`call ${call.remoteNumber} closed: ${reason}${error ? ` (${error.code})` : ''}${durationS !== null ? `, ${durationS} s` : ''}`)
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [call, log])

  if (!snap) return null
  return (
    <section>
      <h2>On a call</h2>
      <p>
        {snap.direction === 'inbound' ? 'From' : 'To'} {snap.contactName ?? snap.remoteNumber}
        {snap.lineNumber ? ` on ${snap.lineNumber}` : ''} · {snap.state}
      </p>
      <button type="button" disabled={snap.state !== 'open'} onClick={() => call.mute(!snap.muted)}>{snap.muted ? 'Unmute' : 'Mute'}</button>
      <button type="button" onClick={() => call.hangup()}>Hang up</button>
    </section>
  )
}

/** The same user's calls in other tabs: only their owner can end them. */
function Elsewhere({ snapshot }: { snapshot: DialerSnapshot }) {
  const calls = snapshot.liveCalls.filter((c) => !c.ownedHere)
  if (calls.length === 0) return null
  return (
    <section>
      <h2>Your calls elsewhere</h2>
      <ul>{calls.map((c) => <li key={c.id}>{c.direction} call{c.lineNumber ? ` on ${c.lineNumber}` : ''}, in another tab</li>)}</ul>
    </section>
  )
}

function Devices({ dialer, onError, log }: { dialer: Dialer; onError: (e: unknown) => void; log: Log }) {
  const [devices, setDevices] = useState<AudioDevices | null>(null)

  useEffect(() => {
    let current = true
    const refresh = () => void dialer.devices().then((d) => { if (current) setDevices(d) }, onError)
    refresh()
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    return () => {
      current = false
      navigator.mediaDevices?.removeEventListener('devicechange', refresh)
    }
  }, [dialer, onError])

  if (!devices) return null
  const pick = (kind: 'input' | 'output', id: string) => {
    const done = kind === 'input' ? dialer.setInputDevice(id) : dialer.setOutputDevice(id)
    done.then(() => {
      log(`${kind === 'input' ? 'microphone' : 'speaker'} switched`)
      return dialer.devices().then(setDevices)
    }).catch(onError)
  }
  return (
    <section>
      <h2>Audio devices</h2>
      <label>
        Microphone{' '}
        <select value={devices.selectedInput ?? ''} onChange={(e) => pick('input', e.target.value)}>
          {devices.inputs.map((d) => <option key={d.id} value={d.id}>{d.label || 'Microphone'}</option>)}
        </select>
      </label>
      <label>
        Speaker{' '}
        <select
          value={devices.selectedOutput ?? ''}
          disabled={!devices.outputSelectionSupported}
          title={devices.outputSelectionSupported ? '' : 'This browser plays calls on the system speaker only.'}
          onChange={(e) => pick('output', e.target.value)}
        >
          {devices.outputs.map((d) => <option key={d.id} value={d.id}>{d.label || 'Speaker'}</option>)}
        </select>
      </label>
    </section>
  )
}
