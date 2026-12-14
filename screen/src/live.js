// Live data for the big screen: one WebSocket to the RUN server, one plain object the scene reads.
//
//   import { connect, useLive } from './live.js'
//   connect()                      // once, at start. Does nothing when there is no server (the slider still works).
//   const live = useLive()         // in a component: re-renders when something changes
//   getLive().panic                // in useFrame: read without re-rendering
//
// Where it connects:
//   ?ws=wss://host/ws?role=screen  in the address bar, or
//   the same host, when the page is served by the server at /screen.
//   Otherwise it stays offline and `live.connected` is false.
//
// Field names follow what the server really sends (shared/types.ts, archil/CONTRACT.md sections 3 and 3b).
// Anything measured on Archil carries `mode`: "live" is real, "fallback" is NOT measured. Show a FALLBACK
// label whenever `live.mode === 'fallback'` or an item has `simulated: true`.
import { useSyncExternalStore } from 'react'

const noIncident = () => ({
  headline: null,   // { id, text, poster, isJudge }
  spike: null,      // { multiple, reason, outflowPerSec, baselinePerSec, queued }  (RUN's detector)
  trace: null,      // Patient Zero: { postId, poster, text, panicked, readIt, viaFriend, links:[{from,to,via}], reason }
  trust: null,      // Trust Card: { postId, score 0-100, verdict, factors:[{label, delta, detail}] }
  futures: null,    // { running, mode, cells[20], done[20], doneCount, complete }
  blocked: null,    // { claim, reason, rewritten }
  recall: null,     // { count }
  brake: null,      // { on }
  diff: null,       // { from, to, files:[{path, change, lines[]}], ms, mode }
  kill: null,       // { killedSandbox, newSandbox, recoveryMs, sandboxesKilled, decisionsLost, mode }
  rewind: null,     // { branch, fromCheckpoint, ms, restoredTick, mode }
  failed: false,    // the bank died
  // The agents (server/src/agents.ts, server/src/door.ts): Claude Code sessions that propose; code decides.
  agents: { redteam: null, planner: null, defense: null, attestation: null, depositors: {}, copycats: [], report: null, commander: null, investigation: null },
})

let snap = {
  connected: false, // socket open
  url: null,
  world: null,      // the full World from the server, 4 times a second
  tick: 0,
  phase: 'idle',    // idle | panic | tracing | futures | defending | saved | rewinding | dead
  safety: true,     // false = RUN is off (the rewind replay)
  panic: 0,         // 0..1: share of depositors in line, gone or very afraid
  cash: 1,          // 0..1: vault cash left
  cashUsd: 0,
  mode: null,       // 'live' | 'fallback' | null (not connected)
  archil: null,     // world.archil: { mode, diskId, branch, lastCheckpoint, sandboxesKilled, decisionsLost, ... }
  log: [],          // last 30 events, newest last: { tick, kind, data }
  ...noIncident(),
}

const subs = new Set()
function set(patch) {
  snap = { ...snap, ...patch }
  for (const fn of subs) fn(snap)
}

export const getLive = () => snap
export function subscribe(fn) {
  subs.add(fn)
  return () => subs.delete(fn)
}
export function useLive() {
  return useSyncExternalStore(subscribe, getLive)
}

/** The server's address, or null when the page is opened on its own (dev server, no ?ws=). */
export function socketUrl() {
  if (typeof location === 'undefined') return null
  const asked = new URLSearchParams(location.search).get('ws')
  if (asked) return asked
  if (location.pathname.startsWith('/screen')) return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=screen`
  return null
}

const DEFAULT_MOVES = ['Do nothing', 'Raise rate', 'Brake', 'Recall + Brake', 'Lie']
const defaultCells = () => Array.from({ length: 20 }, (_, index) => ({ index, world: Math.floor(index / 5), move: DEFAULT_MOVES[index % 5] }))
const fake = (d) => d?.mode === 'fallback' || d?.simulated === true

let runId = null

function onState(world) {
  const patch = {}
  if (world.runId !== runId || (world.tick < snap.tick && world.phase === 'idle')) {
    // reset, or a new server: start a clean incident. (A rewind also goes back in time, but it is never idle:
    // the headline is re-posted at once, and the `rewind` event has already cleared the incident.)
    runId = world.runId
    Object.assign(patch, noIncident())
  }
  const deps = world.depositors ?? []
  const scared = deps.filter((d) => d.status === 'queued' || d.status === 'gone' || d.fear >= 0.6).length
  const start = world.bank?.startCash || 1
  set({
    ...patch,
    world,
    tick: world.tick,
    phase: world.phase,
    safety: world.safety !== false,
    panic: deps.length ? scared / deps.length : 0,
    cash: Math.max(0, Math.min(1, (world.bank?.cash ?? 0) / start)),
    cashUsd: world.bank?.cash ?? 0,
    mode: world.archil?.mode ?? null,
    archil: world.archil ?? null,
    failed: !!world.bank?.failed,
  })
}

function onEvent(e) {
  const d = e.data ?? {}
  const patch = { log: [...snap.log.slice(-29), e] }
  switch (e.kind) {
    case 'post':
      // A copycat (the red team's headline on the live feed) doesn't replace the headline banner: the panel lists it.
      if (d.copycat) patch.agents = { ...snap.agents, copycats: [...(snap.agents.copycats || []), { ...d, recalled: false }] }
      else patch.headline = d
      break

    case 'spike':
      // The server sends a bare one first; RUN's detector follows with the real numbers (detected: true).
      if (d.detected || !snap.spike) patch.spike = d
      break
    case 'trace':
      patch.trace = d
      break
    case 'trust':
      patch.trust = d
      break
    case 'futures_start':
      patch.futures = { running: true, mode: d.mode ?? null, simulated: fake(d), cells: d.cells ?? defaultCells(), done: Array(20).fill(null), doneCount: 0, complete: null }
      break
    case 'future_done': {
      const f = snap.futures ?? { running: true, mode: d.mode ?? null, simulated: fake(d), cells: defaultCells(), done: Array(20).fill(null), doneCount: 0, complete: null }
      const done = f.done.slice()
      if (d.index >= 0 && d.index < 20) done[d.index] = { ...d, simulated: fake(d) }
      patch.futures = { ...f, done, doneCount: done.filter(Boolean).length }
      break
    }
    case 'futures_complete':
      patch.futures = { ...(snap.futures ?? { cells: defaultCells(), done: Array(20).fill(null), doneCount: 0 }), running: false, mode: d.mode ?? snap.futures?.mode ?? null, simulated: fake(d), complete: d }
      break
    case 'blocked':
      patch.blocked = { ...d, claim: d.claim ?? d.draft ?? '', rewritten: d.rewritten ?? d.rewrite ?? '' }
      break
    case 'recall':
      // A copycat's recall marks it on the agents panel; it doesn't replay the big recall wave.
      if (d.copycat) patch.agents = { ...snap.agents, copycats: (snap.agents.copycats || []).map((c) => c.id === d.postId ? { ...c, recalled: true } : c) }
      else patch.recall = { ...d, count: d.count ?? d.passHolders ?? 0 }
      break
    case 'brake':
      patch.brake = { ...d, on: d.on ?? d.brakeOn ?? true }
      break
    case 'archil_diff':
      patch.diff = { ...d, simulated: fake(d) }
      break
    case 'archil_kill':
      patch.kill = { ...d, simulated: fake(d) }
      break
    case 'rewind':
      // Back to before the headline: the incident starts over, this time with RUN off.
      Object.assign(patch, noIncident(), { rewind: { ...d, simulated: fake(d) } })
      break
    case 'bank_failed':
      patch.failed = true
      break
    case 'agent_status': {
      const a = { ...snap.agents }
      a[d.agent] = { ...(a[d.agent] || {}), status: d.status, ms: d.ms, model: d.model, error: d.error, mode: d.mode ?? a[d.agent]?.mode }
      if (d.agent === 'planner' && d.status === 'thinking') a.work = [] // a fresh incident: the War Room starts empty
      if (d.agent === 'investigator' && d.status === 'thinking') { a.invWork = []; a.investigation = null }
      patch.agents = a
      break
    }
    case 'commander': {
      // The incident commander: its status, and each beat it fired (or was refused) with its reason.
      const c = snap.agents.commander || { status: 'thinking', actions: [] }
      const next = { ...c, actions: [...(c.actions || [])] }
      if (d.status) Object.assign(next, { status: d.status, summary: d.summary ?? next.summary, error: d.error, model: d.model ?? next.model })
      if (d.action) {
        const i = next.actions.findIndex((a) => a.action === d.action && a.ok === null)
        if (i >= 0) next.actions[i] = d; else next.actions.push(d)
      }
      if (d.status === 'thinking') next.actions = []
      patch.agents = { ...snap.agents, commander: next }
      break
    }
    case 'agent_work':
      // Tool calls as they happen: the defense agent's War Room tests, the investigator's digging.
      if (d.agent === 'investigator') patch.agents = { ...snap.agents, invWork: [...(snap.agents.invWork || []), d] }
      else patch.agents = { ...snap.agents, work: [...(snap.agents.work || []), d] }
      break
    case 'investigation':
      patch.agents = { ...snap.agents, investigation: d }
      break
    case 'redteam':
      patch.agents = { ...snap.agents, redteam: { ...(snap.agents.redteam || {}), status: 'done', rumors: d.rumors || [], ms: d.ms, model: d.model } }
      break
    case 'agent_plans':
      patch.agents = { ...snap.agents, planner: { ...(snap.agents.planner || {}), status: 'done', plans: d.plans || [], rejected: d.rejected || [], ms: d.ms, model: d.model } }
      break
    case 'defense':
      patch.agents = { ...snap.agents, defense: d }
      break
    case 'incident_report':
      patch.agents = { ...snap.agents, report: d }
      break
    case 'attestation':
      patch.agents = { ...snap.agents, attestation: d }
      break
    case 'depositor_agent':
      patch.agents = { ...snap.agents, depositors: { ...snap.agents.depositors, [d.id]: d } }
      break
  }
  set(patch)
}

let socket = null
let retry = 0
let timer = null

/** Open the connection and keep it open. Safe to call more than once. Returns false when there is no server to talk to. */
export function connect(url = socketUrl()) {
  if (!url) return false
  if (socket && socket.url === url && socket.readyState <= 1) return true
  clearTimeout(timer)
  const ws = new WebSocket(url)
  socket = ws
  set({ url })
  ws.onopen = () => {
    retry = 0
    set({ connected: true })
  }
  ws.onmessage = (m) => {
    let msg
    try { msg = JSON.parse(m.data) } catch { return }
    if (msg?.t === 'state' && msg.world) onState(msg.world)
    else if (msg?.t === 'event' && msg.event?.kind) onEvent(msg.event)
  }
  ws.onclose = () => {
    if (socket !== ws) return
    set({ connected: false })
    retry = Math.min(retry + 1, 6)
    timer = setTimeout(() => connect(url), 300 * 2 ** retry) // 0.6 s, 1.2 s, ... up to about 19 s
  }
  ws.onerror = () => ws.close()
  return true
}

export function disconnect() {
  clearTimeout(timer)
  const ws = socket
  socket = null
  ws?.close()
  set({ connected: false })
}
