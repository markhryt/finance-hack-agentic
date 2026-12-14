// HTML overlay above the 3D scene. Reads the live snapshot only; never blocks the pointer.
// Layout: one top bar (brand, three numbers, data source), the spreading headline as a lower third,
// the 20 futures as a matrix on the right, and the bank's actions as a short list on the left.
import { useLive } from './live.js'
import './hud.css'

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)
const clamp01 = (v) => Math.max(0, Math.min(1, num(v)))
const pct = (v) => `${Math.round(clamp01(v) * 100)}%`
const usd = (v) => `$${Math.round(num(v)).toLocaleString('en-US')}`
const ms = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? `${Math.round(Number(v))}` : '')
const str = (v) => (v === null || v === undefined ? '' : String(v))

const BANK = 'Archil No.1 Bank'
const PHASE = { idle: 'Calm', panic: 'Panic', tracing: 'Tracing the source', futures: 'Testing 20 futures', defending: 'Defending', saved: 'Saved', rewinding: 'Rewinding', dead: 'Bank failed' }
const VERDICT_TONE = { 'LIKELY FAKE': 'red', UNVERIFIED: 'amber', PLAUSIBLE: 'green' }

function Metric({ label, value, sub, meter, tone }) {
  return (
    <div className="hud-metric">
      <div className="hud-label">{label}</div>
      <div className="hud-value">
        {value}
        {sub && <span className="hud-sub">{sub}</span>}
      </div>
      {meter !== undefined && (
        <div className="hud-meter">
          <i className={`hud-bg-${tone}`} style={{ transform: `scaleX(${clamp01(meter)})` }} />
        </div>
      )}
    </div>
  )
}

function Bar({ live }) {
  const fallback = live.mode === 'fallback'
  const cash = clamp01(live.cash), panic = clamp01(live.panic)
  const message = str(live.world?.bank?.message).replace(/first city bank/gi, BANK).trim()
  return (
    <header className="hud-bar">
      <div className="hud-brand">
        <span className="hud-mark">RUN</span>
        <span className="hud-bank">
          {BANK}
          {message && <span className="hud-message">{message.replace(new RegExp(`^${BANK}:\\s*`, 'i'), '')}</span>}
        </span>
      </div>
      <div className="hud-metrics">
        <Metric label="Vault" value={usd(live.cashUsd)} sub={pct(cash)} meter={cash} tone={cash < 0.25 ? 'red' : cash < 0.5 ? 'amber' : 'green'} />
        <Metric label="Afraid" value={pct(panic)} meter={panic} tone={panic > 0.6 ? 'red' : panic > 0.3 ? 'amber' : 'green'} />
        <Metric label="Status" value={PHASE[live.phase] || str(live.phase) || 'Calm'} />
      </div>
      <div className="hud-state">
        {live.failed && <span className="hud-flag hud-fg-red">Bank failed</span>}
        {live.safety === false && <span className="hud-flag hud-fg-amber">RUN is off</span>}
        <span className={`hud-source hud-fg-${fallback ? 'amber' : 'green'}`}>
          <i />
          {fallback ? 'Fallback, not measured' : 'Live on Archil'}
        </span>
      </div>
    </header>
  )
}

function Headline({ headline, trust }) {
  if (!headline) return null
  const verdict = str(trust?.verdict).toUpperCase()
  const tone = VERDICT_TONE[verdict] || 'amber'
  const factors = Array.isArray(trust?.factors) ? trust.factors.slice(0, 3) : []
  return (
    <section className="hud-headline" key={str(headline.id) || str(headline.text)}>
      <div className="hud-label hud-fg-red">
        <i className="hud-dot" />
        Spreading now
        <span className="hud-poster">{str(headline.poster) || 'Unknown'}</span>
      </div>
      <p className="hud-headline-text">{str(headline.text)}</p>
      {trust && (
        <div className="hud-trust">
          <div className={`hud-score hud-fg-${tone}`}>
            <b>{Math.round(num(trust.score))}</b>
            <span>/100</span>
          </div>
          <div className="hud-trust-body">
            <div className={`hud-verdict hud-fg-${tone}`}>{verdict || 'UNVERIFIED'}</div>
            <div className="hud-factors">{factors.map((f) => str(f?.label)).filter(Boolean).join('  ·  ')}</div>
          </div>
        </div>
      )}
    </section>
  )
}

function Futures({ futures }) {
  if (!futures) return null
  const cells = Array.isArray(futures.cells) ? futures.cells : []
  const done = Array.isArray(futures.done) ? futures.done : []
  const complete = futures.complete || null
  const moves = [0, 1, 2, 3, 4].map((i) => str(cells[i]?.move) || `Move ${i + 1}`)
  const simulated = futures.simulated === true || done.some((d) => d?.simulated === true)
  let winCol = -1
  if (complete) {
    winCol = moves.findIndex((m) => m === str(complete.winner))
    if (winCol < 0 && complete.winnerId) winCol = [0, 1, 2, 3, 4].findIndex((i) => cells[i]?.moveId === complete.winnerId)
  }
  const doneCount = Number.isFinite(futures.doneCount) ? futures.doneCount : done.filter(Boolean).length
  return (
    <section className="hud-futures">
      <div className="hud-futures-head">
        <div>
          <div className="hud-label">Futures tested</div>
          <div className="hud-value">
            {doneCount}
            <span className="hud-sub">of 20</span>
          </div>
        </div>
        {complete && (
          <div className="hud-timing">
            <div className="hud-label">Median / p95</div>
            <div className="hud-value hud-small">
              {ms(complete.medianMs) || 'n/a'}
              <span className="hud-sub">/ {ms(complete.p95Ms) || 'n/a'} ms</span>
            </div>
          </div>
        )}
      </div>
      <div className="hud-matrix">
        {moves.map((m, c) => (
          <div key={`h${c}`} className={`hud-move${c === winCol ? ' hud-win' : ''}`}>
            {cells[c]?.source === 'agent' && <span className="hud-ai">AI</span>}
            {m}
          </div>
        ))}
        {Array.from({ length: 20 }, (_, i) => {
          const d = done[i]
          const state = !d ? 'hud-pending' : d.survived ? 'hud-ok' : 'hud-bad'
          return (
            <div key={i} className={`hud-cell ${state}${i % 5 === winCol ? ' hud-win' : ''}`}>
              {d && <span>{ms(d.ms)}</span>}
            </div>
          )
        })}
      </div>
      <div className="hud-legend">
        <span><i className="hud-bg-green" />Bank survives</span>
        <span><i className="hud-bg-red" />Bank fails</span>
        <span className="hud-legend-note">numbers are ms per future</span>
      </div>
      {complete && (
        <div className="hud-winner">
          <div className="hud-label">Best move</div>
          <div className="hud-winner-name">
            {cells.some((c) => c?.moveId === complete.winnerId && c?.source === 'agent') && <span className="hud-ai">AI</span>}
            {str(complete.winner) || 'None'}
          </div>
        </div>
      )}
      {simulated && <div className="hud-note hud-fg-amber">Fallback: these timings are not measured on Archil</div>}
    </section>
  )
}

function Actions({ live }) {
  const lines = []
  if (live.blocked) lines.push({ key: 'blocked', tone: 'red', label: 'Blocked a false claim', text: str(live.blocked.rewritten) || str(live.blocked.claim) })
  if (live.recall) lines.push({ key: 'recall', tone: 'cyan', label: 'Recall sent', text: `${Math.round(num(live.recall.count))} pass holders asked to stay` })
  if (live.brake && live.brake.on !== false) lines.push({ key: 'brake', tone: 'amber', label: 'Payouts paced', text: 'Still paying, in order' })
  if (!lines.length) return null
  return (
    <section className="hud-actions">
      {lines.map((l) => (
        <div key={l.key} className="hud-action">
          <i className={`hud-bg-${l.tone}`} />
          <div>
            <div className="hud-label">{l.label}</div>
            <div className="hud-action-text">{l.text}</div>
          </div>
        </div>
      ))}
    </section>
  )
}

const STATUS_TEXT = { thinking: 'Thinking', done: 'Done', failed: 'Fell back to the playbook', off: 'Off' }
const short = (s, n) => { const t = str(s); return t.length > n ? `${t.slice(0, n - 1)}…` : t }

function AgentLine({ name, a }) {
  if (!a) return null
  const tone = a.status === 'failed' ? 'amber' : a.status === 'done' ? 'green' : 'cyan'
  return (
    <div className="hud-agent-head">
      <i className={`hud-dot hud-bg-${tone}${a.status === 'thinking' ? ' hud-pulse' : ''}`} />
      <span className="hud-agent-name">{name}</span>
      <span className="hud-agent-meta">{STATUS_TEXT[a.status] || str(a.status)}{a.model ? ` · ${a.model}` : ''}{a.ms ? ` · ${(a.ms / 1000).toFixed(1)} s` : ''}</span>
    </div>
  )
}

function Agents({ live }) {
  const ag = live.agents || {}
  const deps = Object.values(ag.depositors || {})
  if (!ag.redteam && !ag.planner && !deps.length && !ag.report && !ag.commander && !ag.investigator) return null
  if (live.diff) return null // the Archil diff drawer takes this spot
  const plans = ag.planner?.plans || []
  const rejected = ag.planner?.rejected || []
  const rumors = ag.redteam?.rumors || []
  return (
    <section className="hud-agents">
      <div className="hud-label">Agents <span className="hud-agent-note">Claude proposes · code decides</span></div>
      {ag.commander && (
        <div className="hud-agent hud-agent-commander">
          <AgentLine name="Incident commander" a={ag.commander} />
          {(ag.commander.actions || []).slice(-4).map((a, i) => (
            <div key={i} className="hud-agent-item">
              <span className={`hud-tag hud-fg-${a.refused ? 'amber' : a.ok === false ? 'red' : a.ok ? 'green' : 'cyan'}`}>
                {a.refused ? 'refused' : a.ok === null ? 'running' : a.ok ? 'done' : 'failed'}
              </span>
              <b>{str(a.action).replace(/_/g, ' ')}</b> {short(a.refused || a.why, 90)}
            </div>
          ))}
          {ag.commander.summary && <p className="hud-thought">{short(ag.commander.summary, 220)}</p>}
        </div>
      )}
      {ag.investigator && (
        <div className="hud-agent">
          <AgentLine name="Investigator" a={ag.investigator} />
          {!ag.investigation && (ag.invWork || []).length > 0 && (
            <div className="hud-agent-item hud-agent-meta">
              {(ag.invWork || []).map((e) => str(e.tool).replace(/_/g, ' ')).join(' → ')}
            </div>
          )}
          {ag.investigation && (
            <>
              <div className="hud-agent-item">
                <span className={`hud-tag hud-fg-${ag.investigation.verdict === 'likely_fake' ? 'red' : ag.investigation.verdict === 'credible' ? 'green' : 'amber'}`}>
                  {str(ag.investigation.verdict).replace('_', ' ')} · {Math.round(num(ag.investigation.confidence) * 100)}%
                </span>
                started by <b>{str(ag.investigation.originPoster)}</b>
                {ag.investigation.disagreesWithTrustScore && <span className="hud-tag hud-fg-amber">disagrees with trust score: check</span>}
              </div>
              {(ag.investigation.evidence || []).slice(0, 2).map((e, i) => <p key={i} className="hud-thought">{short(e, 140)}</p>)}
            </>
          )}
        </div>
      )}
      {ag.redteam && (
        <div className="hud-agent">
          <AgentLine name="Red team" a={ag.redteam} />
          {(ag.copycats || []).map((c) => (
            <div key={c.id} className="hud-agent-item">
              <span className={`hud-tag hud-fg-${c.recalled ? 'green' : 'red'}`}>{c.recalled ? 'recalled' : 'on the feed'}</span>
              {short(c.text, 80)}
            </div>
          ))}
          {!(ag.copycats || []).length && rumors.slice(0, 2).map((r, i) => (
            <div key={i} className="hud-agent-item">
              <span className={`hud-chip hud-fg-${VERDICT_TONE[str(r.verdict)] || 'amber'}`}>{Math.round(num(r.trustScore))}</span>
              {short(r.text, 96)}
            </div>
          ))}
        </div>
      )}
      {ag.planner && (
        <div className="hud-agent">
          <AgentLine name="Defense agent" a={ag.planner} />
          {(ag.work || []).some((e) => e.tool === 'test_plan') && (
            <div className="hud-agent-item hud-agent-meta">
              War Room: {(ag.work || []).filter((e) => e.tool === 'test_plan').length} drafts tested in the simulator
            </div>
          )}
          {!plans.length && (ag.work || []).filter((e) => e.tool === 'test_plan').slice(-4).map((e, i) => (
            <div key={`w${i}`} className="hud-agent-item">
              {e.refused
                ? <><span className="hud-tag hud-fg-red">refused</span>{str(e.label)}</>
                : <><span className={`hud-tag hud-fg-${e.beatsPlaybook ? 'green' : 'amber'}`}>{num(e.survived)}/{num(e.worlds)} · kept {num(e.keptPct)}%</span>{str(e.label)}</>}
            </div>
          ))}
          {plans.map((p) => (
            <div key={p.id} className="hud-agent-item"><b>{str(p.label)}</b> {short(p.summary, 70)}</div>
          ))}
          {rejected.map((r, i) => (
            <div key={`r${i}`} className="hud-agent-item hud-fg-red"><b>Refused</b> {str(r.label)}: {short(r.reason, 70)}</div>
          ))}
          {ag.defense && (
            <div className="hud-agent-item hud-agent-applied">
              Applied <b>{str(ag.defense.move)}</b>{ag.defense.source === 'agent' ? ' (AI plan)' : ''}
              {ag.attestation && <span className="hud-fg-green"> · signed {str(ag.attestation.keyId).slice(0, 8)}</span>}
            </div>
          )}
        </div>
      )}
      {ag.report && (
        <div className="hud-agent hud-agent-report">
          <div className="hud-agent-head">
            <span className="hud-agent-name">Incident report</span>
            <span className="hud-agent-meta">{ag.report.source === 'agent' ? `${str(ag.report.model)} · numbers checked` : 'written by code'}</span>
          </div>
          <p className="hud-thought">{short(ag.report.summary, 300)}</p>
          {ag.report.lesson && <div className="hud-agent-item"><b>Lesson</b> {short(ag.report.lesson, 140)}</div>}
        </div>
      )}
      {deps.length > 0 && (
        <div className="hud-agent">
          <div className="hud-agent-head"><span className="hud-agent-name">Depositor agents</span></div>
          {deps.map((d) => (
            <div key={d.id} className="hud-depositor">
              <div>
                <b>{str(d.name)}</b>
                <span className="hud-agent-meta"> {str(d.model)}</span>
                {d.error ? <span className="hud-tag hud-fg-amber">no answer</span> : (
                  <span className={`hud-tag hud-fg-${d.decision === 'withdraw' ? 'red' : 'green'}`}>{d.decision === 'withdraw' ? 'Withdraws' : 'Stays'}</span>
                )}
                {d.verified && <span className="hud-tag hud-fg-cyan">checked signature</span>}
                {d.canVerify === false && <span className="hud-tag">news only</span>}
              </div>
              {d.thought && <p className="hud-thought">“{short(d.thought, 120)}”</p>}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export default function Hud() {
  const live = useLive()
  if (!live?.connected) return null
  return (
    <div className="hud-root">
      <Bar live={live} />
      <Actions live={live} />
      <Futures futures={live.futures} />
      <Headline headline={live.headline} trust={live.trust} />
      <Agents live={live} />
    </div>
  )
}
