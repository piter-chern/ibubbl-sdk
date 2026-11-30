// @ts-check
// A whole dialer page on @ibubbl/dialer, in plain JavaScript (type-checked
// through JSDoc). It shows the pieces an integration needs:
//
// - auth: the tokenProvider asks examples/node-token-server, which mints with
//   the API key. The key never reaches this page;
// - start() and enableAudio() from clicks (browsers allow audio only after one);
// - outbound with a "Calling from" picker preselected by conversationLineFor();
// - inbound: answer or ignore a ringing call;
// - mute/unmute, microphone and speaker switching, and a clean hang-up.
//
// The Dialer is created ONCE, when the page loads, and lives as long as the
// page. Destroying it while a call rings drops that call from this page (other
// tabs and the dashboard keep ringing, but this page can no longer answer it),
// so never create one per view.

import { CallLimitReachedError, Dialer, DialerError } from '@ibubbl/dialer'

/** @typedef {import('@ibubbl/dialer').Call} Call */
/** @typedef {import('@ibubbl/dialer').TokenRequest} TokenRequest */
/** @typedef {import('@ibubbl/dialer').TokenResponse} TokenResponse */

// ---- auth -------------------------------------------------------------------

/**
 * Gets a dialer token from your server. Pass `sessionId` through: the server
 * sends it back to iBubbl so the session (and its call limits) is reused.
 *
 * @param {TokenRequest} request
 * @returns {Promise<TokenResponse>}
 */
async function tokenProvider({ sessionId }) {
  const res = await fetch('/api/ibubbl-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  })
  /** @type {any} */
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    // Keeping iBubbl's code tells the SDK whether retrying can help
    // (rate_limited: yes; dialer_not_enabled: no).
    throw Object.assign(new Error(body?.error?.message ?? `The token server answered ${res.status}.`), { code: body?.error?.code })
  }
  return body
}

// ---- the one Dialer -----------------------------------------------------------

const dialer = new Dialer({ tokenProvider, logLevel: 'info' })

// ---- DOM helpers ----------------------------------------------------------------

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {{ new (): T }} type
 * @returns {T}
 */
function el(id, type) {
  const node = document.getElementById(id)
  if (!(node instanceof type)) throw new Error(`#${id} is missing`)
  return node
}

const ui = {
  status: el('status', HTMLElement),
  start: el('start', HTMLButtonElement),
  enableAudio: el('enable-audio', HTMLButtonElement),
  warnings: el('warnings', HTMLUListElement),
  error: el('error', HTMLParagraphElement),
  outbound: el('outbound', HTMLElement),
  form: el('call-form', HTMLFormElement),
  number: el('number', HTMLInputElement),
  line: el('line', HTMLSelectElement),
  lineHint: el('line-hint', HTMLParagraphElement),
  call: el('call', HTMLButtonElement),
  incoming: el('incoming', HTMLElement),
  incomingList: el('incoming-list', HTMLUListElement),
  active: el('active', HTMLElement),
  activeWho: el('active-who', HTMLSpanElement),
  activeState: el('active-state', HTMLSpanElement),
  mute: el('mute', HTMLButtonElement),
  hangup: el('hangup', HTMLButtonElement),
  elsewhere: el('elsewhere', HTMLElement),
  elsewhereList: el('elsewhere-list', HTMLUListElement),
  devices: el('devices', HTMLElement),
  input: el('input', HTMLSelectElement),
  output: el('output', HTMLSelectElement),
  log: el('log', HTMLOListElement),
}

/** @param {string} text */
function log(text) {
  const li = document.createElement('li')
  li.textContent = `${new Date().toLocaleTimeString()} ${text}`
  ui.log.prepend(li)
  while (ui.log.children.length > 200) ui.log.lastElementChild?.remove()
}

/** @param {unknown} err */
function describe(err) {
  if (err instanceof CallLimitReachedError) {
    const when = err.retryAt ? `after ${new Date(err.retryAt).toLocaleTimeString()}` : err.retryInS !== null ? `in ${err.retryInS} s` : 'later'
    return `A calling limit is reached (${err.limit ?? 'limit'}). Try again ${when}.`
  }
  if (err instanceof DialerError) return `${err.code}: ${err.message}`
  return err instanceof Error ? err.message : String(err)
}

/** @param {unknown} err */
function showError(err) {
  ui.error.textContent = describe(err)
  ui.error.hidden = false
  log(`error ${describe(err)}`)
}

function clearError() {
  ui.error.hidden = true
}

/**
 * @param {HTMLElement} parent
 * @param {string} text
 * @param {Array<[string, () => void]>} [buttons]
 */
function addItem(parent, text, buttons = []) {
  const li = document.createElement('li')
  li.append(text, ' ')
  for (const [label, onClick] of buttons) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label
    b.onclick = onClick
    li.append(b)
  }
  parent.append(li)
}

// ---- start and audio: both from clicks ------------------------------------------

ui.start.onclick = async () => {
  clearError()
  ui.start.disabled = true
  try {
    await dialer.start() // asks for the microphone and unlocks audio inside this click
    log('ready')
    await refreshDevices()
  } catch (err) {
    showError(err)
    ui.start.disabled = false
  }
}

ui.enableAudio.onclick = async () => {
  const playable = await dialer.enableAudio()
  log(`enableAudio → audio playable: ${playable}`)
}

dialer.on('audio', ({ playable }) => log(`audio playable: ${playable}`))
dialer.on('warning', (w) => log(`warning ${w}`))
dialer.on('warningCleared', (w) => log(`warning cleared ${w}`))
dialer.on('error', (err) => showError(err))
dialer.on('tokenRefreshFailed', ({ error, retryInMs }) => log(`token refresh failed (${error.code}); retry in ${retryInMs ?? '?'} ms`))
dialer.on('limitReached', ({ error }) => log(`limit reached${error ? `: ${describe(error)}` : ''}`))

// ---- outbound: the "Calling from" picker -----------------------------------------

let linesShown = ''
// true once the rep picks a line by hand. Only then does call() get a lineId:
// otherwise iBubbl picks the line itself (the conversation's line when it can).
let userPickedLine = false
// true from a number change until its preview answers: Call waits for it, so
// the rep sees the line the call will use before placing it.
let previewPending = false
let previewSeq = 0
/** @type {ReturnType<typeof setTimeout> | undefined} */
let previewTimer

function renderLines() {
  const { lines, defaultLineId } = dialer.getSnapshot()
  const key = lines.map((l) => l.id).join(',')
  if (key === linesShown) return
  linesShown = key
  ui.line.replaceChildren(...lines.map((l) => new Option(l.number, l.id, false, l.id === defaultLineId)))
}

// A manual pick wins: a preview still on its way is dropped, and Call stops waiting.
ui.line.onchange = () => {
  userPickedLine = true
  previewPending = false
  ui.lineHint.textContent = ''
  render()
}

// Ask iBubbl which line a call to this number would use (it writes nothing)
// and preselect it: calling from the conversation's line keeps the contact's
// thread on one number. Every number change runs a new preview.
ui.number.oninput = () => {
  userPickedLine = false
  ++previewSeq // an answer for the previous number is now stale
  ui.lineHint.textContent = ''
  clearTimeout(previewTimer)
  previewPending = dialer.isReady && ui.number.value.replace(/\D/g, '').length >= 7
  if (previewPending) previewTimer = setTimeout(previewLine, 300)
  render()
}

async function previewLine() {
  const seq = ++previewSeq
  /** @param {() => void} apply */
  const settle = (apply) => {
    if (seq !== previewSeq || userPickedLine) return // stale, or the rep picked by hand
    apply()
    previewPending = false
    render()
  }
  try {
    const preview = await dialer.conversationLineFor(ui.number.value.trim())
    settle(() => {
      if (preview.line && [...ui.line.options].some((o) => o.value === preview.line?.id)) ui.line.value = preview.line.id
      if (preview.reason === 'line_not_allowed') ui.lineHint.textContent = 'This contact\'s conversation is on a line this page may not use: pick a line.'
      else if (preview.reason === 'line_unusable') ui.lineHint.textContent = 'This contact\'s conversation line can\'t call right now: pick another line.'
      else if (preview.conversationLine && preview.line?.id === preview.conversationLine.id) ui.lineHint.textContent = 'Preselected: the line this contact\'s conversation is on.'
      else if (preview.line) ui.lineHint.textContent = 'Preselected: the line a call would use.'
    })
  } catch (err) {
    // A failed preview doesn't block the call: call() reports its own error.
    settle(() => {
      if (!(err instanceof DialerError && err.code === 'invalid_number')) log(`line preview failed: ${describe(err)}`)
    })
  }
}

ui.form.addEventListener('submit', async (event) => {
  event.preventDefault()
  clearError()
  try {
    const call = await dialer.call(ui.number.value, userPickedLine && ui.line.value ? { lineId: ui.line.value } : {})
    watch(call)
  } catch (err) {
    showError(err) // line_not_allowed, number_suppressed, CallLimitReachedError…
  }
})

// ---- inbound -----------------------------------------------------------------------

dialer.on('incoming', (call) => {
  log(`incoming from ${call.remoteNumber}`)
  watch(call)
})

// ---- the active call: mute and a clean hang-up ---------------------------------------

/** @param {Call} call */
function watch(call) {
  call.on('state', (state) => log(`call ${call.remoteNumber}: ${state}`))
  call.on('mute', (muted) => log(`call ${call.remoteNumber}: ${muted ? 'muted' : 'unmuted'}`))
  call.on('warning', (w) => log(`call warning ${w}`))
  call.on('error', (err) => log(`call error ${describe(err)}`))
  call.on('closed', ({ reason, error, durationS }) => {
    log(`call ${call.remoteNumber} closed: ${reason}${error ? ` (${error.code})` : ''}${durationS !== null ? `, ${durationS} s` : ''}`)
  })
}

ui.mute.onclick = () => {
  const call = dialer.activeCall
  if (call) call.mute(!call.muted)
}

ui.hangup.onclick = () => dialer.activeCall?.hangup()

// ---- devices ------------------------------------------------------------------------------

async function refreshDevices() {
  if (!dialer.isReady) return
  const d = await dialer.devices()
  ui.input.replaceChildren(...d.inputs.map((x) => new Option(x.label || 'Microphone', x.id, false, x.id === d.selectedInput)))
  ui.output.replaceChildren(...d.outputs.map((x) => new Option(x.label || 'Speaker', x.id, false, x.id === d.selectedOutput)))
  ui.output.disabled = !d.outputSelectionSupported
  ui.output.title = d.outputSelectionSupported ? '' : 'This browser plays calls on the system speaker only.'
  ui.devices.hidden = false
}

ui.input.onchange = () => dialer.setInputDevice(ui.input.value).then(() => log('microphone switched'), showError)
ui.output.onchange = () => dialer.setOutputDevice(ui.output.value).then(() => log('speaker switched'), showError)
navigator.mediaDevices?.addEventListener('devicechange', () => void refreshDevices().catch(showError))

// ---- render from the snapshot ----------------------------------------------------------------

function render() {
  const snap = dialer.getSnapshot()
  ui.status.textContent = snap.status
  ui.start.hidden = snap.status !== 'idle' && snap.status !== 'stopped'
  ui.enableAudio.hidden = !snap.isReady || snap.audioPlayable
  ui.warnings.replaceChildren(...snap.warnings.map((w) => Object.assign(document.createElement('li'), { textContent: w })))

  ui.outbound.hidden = !snap.isReady
  renderLines()

  const incoming = dialer.incomingCalls
  ui.incoming.hidden = incoming.length === 0
  ui.incomingList.replaceChildren()
  for (const call of incoming) {
    const who = call.contactName ? `${call.contactName} (${call.remoteNumber})` : call.remoteNumber
    addItem(ui.incomingList, `${who}${call.lineNumber ? ` → ${call.lineNumber}` : ''}`, [
      ['Answer', () => { try { call.accept() } catch (err) { showError(err) } }],
      ['Ignore', () => call.ignore()], // stops ringing here only; it keeps ringing for the others
    ])
  }

  const active = dialer.activeCall
  ui.active.hidden = !active
  ui.call.disabled = !!active || previewPending
  if (active) {
    ui.activeWho.textContent = `${active.direction === 'inbound' ? 'From' : 'To'} ${active.contactName ?? active.remoteNumber}${active.lineNumber ? ` on ${active.lineNumber}` : ''}`
    ui.activeState.textContent = active.state
    ui.mute.textContent = active.muted ? 'Unmute' : 'Mute'
    ui.mute.disabled = active.state !== 'open'
  }

  // The same user's calls in other tabs: only their owner can end them.
  const elsewhere = snap.liveCalls.filter((c) => !c.ownedHere)
  ui.elsewhere.hidden = elsewhere.length === 0
  ui.elsewhereList.replaceChildren()
  for (const c of elsewhere) addItem(ui.elsewhereList, `${c.direction} call${c.lineNumber ? ` on ${c.lineNumber}` : ''}, in another tab`)
}

dialer.subscribe(render)
render()
