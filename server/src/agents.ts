// The agent loop around an incident. Plain code decides when each agent runs and what it may change; the agents
// (Claude, through the Claude Code harness in agent/llm.ts) only propose.
//
//   headline lands  → red team writes the follow-up attacks the futures will face         (event "redteam")
//   RUN's trust     → defense agent writes up to 3 plans; the Honesty Gate vets each one   (event "agent_plans")
//   run_futures     → the vetted plans run as real Archil futures next to playbook baselines
//   futures done    → the code picks the winner from the measured results                 (decision())
//   apply_defense   → the server applies exactly the winning plan (beats.ts)
//   afterwards      → the incident is written to the agent's memory for next time
//
// Every step has a fallback: AGENT=off, a slow call or a bad answer leaves today's playbook in place, and the
// screen is told (event "agent_status").
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { World } from "../../shared/types.ts";
import type { TrustData } from "../../agent/index.ts";
import { trustScore } from "../../agent/index.ts";
import { agentEnabled } from "../../agent/llm.ts";
import { describePlan, proposePlans, type PlannerResult } from "../../agent/planner.ts";
import { attack, type RedTeamResult } from "../../agent/redteam.ts";
import { rememberIncident, rememberLesson } from "../../agent/incidents.ts";
import { investigate, type Investigation, type Snapshot } from "../../agent/investigator.ts";
import { TICK_MS } from "./config.ts";
import { templateReport, writeReport, type IncidentFacts, type Report } from "../../agent/reporter.ts";
import type { DefensePlan, ScenarioRumor } from "../../sim/src/futures.ts";
import { emit, onEmit, state } from "./state.ts";
import { moderate } from "./moderation.ts";
import { armCopycats } from "./copycats.ts";

type AgentName = "planner" | "redteam" | "reporter" | "investigator";
const envMs = (name: string, dflt: number) => { const n = Number(process.env[name]); return Number.isFinite(n) && n >= 0 ? n : dflt; };
/** How long run_futures waits for an agent that is still thinking before it runs the playbook instead. */
// The War Room agent tests drafts before answering (~20-30 s), so it gets longer than a one-shot answer (~7 s).
export const AGENT_WAIT_MS = () => envMs("AGENT_WAIT_MS", process.env.PLANNER_TOOLS === "off" ? 12_000 : 40_000);

interface Incident {
  id: number;
  headline: { text: string; poster: string };
  trace: Record<string, unknown> | null;
  spike: Record<string, unknown> | null;
  trust: TrustData | null;
  redteam: Promise<RedTeamResult | null> | null;
  redteamResult: RedTeamResult | null;
  planner: Promise<PlannerResult | null> | null;
  plannerResult: PlannerResult | null;
  /** The columns actually tested, in grid order. */
  tested: DefensePlan[];
  decision: { plan: DefensePlan | null; label: string; reason: string; source: string } | null;
  /** The futures' per-plan results (futures_complete). */
  results: { id: string; label: string; survived: number; worlds: number; cashPct: number; keptPct?: number }[];
  /** Each depositor agent's latest decision. */
  depositors: Record<string, { name: string; decision: string; verified: boolean }>;
  reported: boolean;
  /** The War Room's files (when the defense agent works with tools), and the world it was given. */
  room?: { file: string; log: string; world: World };
  /** The agent's tool calls in the War Room, as logged. */
  work: Record<string, unknown>[];
  investigating?: boolean;
  investigation?: Investigation;
}

let seq = 0;
let cur: Incident | null = null;
let playbookP: Promise<Record<string, DefensePlan> | null> | null = null;

/** p1's playbook moves as plans (sim/src/futures.ts PLAYBOOK), or null when the sim isn't there. */
function playbook(): Promise<Record<string, DefensePlan> | null> {
  playbookP ??= import("../../sim/src/futures.ts").then((m) => m.PLAYBOOK as Record<string, DefensePlan>, () => null);
  return playbookP;
}

const status = (agent: AgentName, s: "thinking" | "done" | "failed" | "off" | "refused", extra: Record<string, unknown> = {}) =>
  emit("agent_status", { agent, status: s, ...extra });

/** Forget the incident (Reset, Rewind). Calls still in flight finish into nothing. */
export function resetAgents() {
  cur = null;
}

function startRedTeam(inc: Incident) {
  if (!agentEnabled()) { status("redteam", "off"); return; }
  status("redteam", "thinking");
  inc.redteam = attack(inc.headline)
    .then((r) => {
      // Moderation: a headline the server would refuse from a phone is dropped here too.
      const ok = (x: ScenarioRumor) => moderate(x.text, "headline").ok;
      const second = r.second_headline.filter(ok);
      const res: RedTeamResult = { ...r, rumor_worse: ok(r.rumor_worse) ? r.rumor_worse : (second[0] ?? r.rumor_worse), second_headline: second };
      if (!ok(res.rumor_worse) || !second.length) throw new Error("red team headlines failed moderation");
      if (cur !== inc) return null;
      inc.redteamResult = res;
      armCopycats(res.second_headline); // COPYCATS=on: they land on the live feed too
      writeRoom(inc); // the defense agent's tests now face the red team's headlines
      // Does RUN's own (plain-code) trust score catch the red team? Shown on screen, and a cheap eval signal.
      const scored = [
        { scenario: "rumor_worse", ...res.rumor_worse },
        ...res.second_headline.map((x) => ({ scenario: "second_headline", ...x })),
      ].map((x) => {
        const post = { id: `redteam-${x.scenario}`, text: x.text, poster: x.poster, claimsSource: x.claimsSource, postedAt: state.world.tick, copiedBy: [] };
        const t = trustScore(post, state.world);
        return { ...x, trustScore: t.score, verdict: t.verdict };
      });
      status("redteam", "done", { ms: r.ms, model: r.model });
      emit("redteam", { rumors: scored, ms: r.ms, model: r.model });
      return res;
    })
    .catch((e) => {
      if (cur === inc) status("redteam", "failed", { error: String(e?.message ?? e).slice(0, 200) });
      return null;
    });
}

/** The defense agent works in the War Room (tools: test drafts in the sim, check statements) unless PLANNER_TOOLS=off. */
export const warRoomEnabled = () => process.env.PLANNER_TOOLS !== "off";

/** The War Room's incident file: the world as it was when the planner started, plus the red team's headlines when in. */
function writeRoom(inc: Incident) {
  if (!inc.room) return;
  const rumors = inc.redteamResult ? { rumor_worse: inc.redteamResult.rumor_worse, second_headline: inc.redteamResult.second_headline } : undefined;
  try {
    const investigation = inc.investigation ? { originPoster: inc.investigation.originPoster, verdict: inc.investigation.verdict, confidence: inc.investigation.confidence, evidence: inc.investigation.evidence } : null;
    fs.writeFileSync(inc.room.file, JSON.stringify({ world: inc.room.world, headline: inc.headline, trust: inc.trust, trace: inc.trace, spike: inc.spike, rumors, investigation }));
  } catch (e) { console.error("[agents] war room file", e); }
}

/** Tail an agent's tool-call log while it works: each call becomes an "agent_work" event on screen. */
function tailLog(inc: Incident, file: string, agent: "planner" | "investigator", onEntry: (e: Record<string, unknown>) => void): () => void {
  let seen = 0;
  let n = 0;
  const pump = () => {
    if (cur !== inc) return;
    let lines: string[] = [];
    try { lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean); } catch { return; }
    for (const l of lines.slice(seen)) {
      try {
        const e = JSON.parse(l);
        onEntry(e);
        emit("agent_work", { agent, n: ++n, ...e });
      } catch { /* a half-written line: next pump */ }
    }
    seen = lines.length;
  };
  const t = setInterval(pump, 400);
  return () => { clearInterval(t); pump(); };
}
const tailRoom = (inc: Incident) => tailLog(inc, inc.room!.log, "planner", (e) => inc.work.push(e));

/** The investigator digs into the feed once RUN's Patient Zero trace fires (INVESTIGATOR=off turns it off). */
export const investigatorEnabled = () => process.env.INVESTIGATOR !== "off";

function startInvestigator(inc: Incident) {
  if (!agentEnabled() || !investigatorEnabled() || inc.investigating) return;
  inc.investigating = true;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-investigate-"));
  const files = { file: path.join(dir, "snapshot.json"), log: path.join(dir, "log.jsonl") };
  fs.writeFileSync(files.log, "");
  const w = state.world;
  const snap: Snapshot = {
    posts: w.posts.map((p) => ({ id: p.id, text: p.text, poster: p.poster, claimsSource: p.claimsSource, postedAt: p.postedAt, copiedBy: [...(p.copiedBy ?? [])] })),
    depositors: w.depositors.map((d) => ({ id: d.id, status: d.status, friends: [...(d.friends ?? [])], readPostIds: [...(d.readPostIds ?? [])] })),
    tick: w.tick, tickMs: TICK_MS,
  };
  status("investigator", "thinking");
  const stop = tailLog(inc, files.log, "investigator", () => {});
  investigate(snap, inc.trust?.score ?? null, files)
    .then((r) => {
      stop();
      if (cur !== inc) return;
      inc.investigation = r;
      writeRoom(inc); // hand-off: the defense agent's get_situation now includes the investigator's findings
      status("investigator", "done", { ms: r.ms, model: r.model });
      emit("investigation", { ...r, trustScore: inc.trust?.score ?? null });
    })
    .catch((e) => {
      stop();
      if (cur === inc) status("investigator", "failed", { error: String(e?.message ?? e).slice(0, 200) });
    });
}

function startPlanner(inc: Incident) {
  if (!agentEnabled()) { status("planner", "off"); return; }
  const tools = warRoomEnabled();
  if (tools) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-war-room-"));
    inc.room = { file: path.join(dir, "room.json"), log: path.join(dir, "log.jsonl"), world: structuredClone(state.world) };
    fs.writeFileSync(inc.room.log, "");
    writeRoom(inc);
  }
  status("planner", "thinking", { mode: tools ? "war-room" : "one-shot" });
  const stopTail = tools ? tailRoom(inc) : () => {};
  const input = { world: state.world, headline: inc.headline, trust: inc.trust, trace: inc.trace as any, spike: inc.spike as any };
  inc.planner = proposePlans(input, undefined, inc.room ? { file: inc.room.file, log: inc.room.log } : undefined)
    .then((r) => {
      stopTail();
      if (cur !== inc) return null;
      inc.plannerResult = r;
      status("planner", "done", { ms: r.ms, model: r.model, tests: inc.work.filter((e) => e.tool === "test_plan").length });
      emit("agent_plans", {
        plans: r.plans.map((p) => ({ id: p.id, label: p.label, summary: describePlan(p), rationale: p.rationale, actions: p.actions })),
        rejected: r.rejected,
        ms: r.ms,
        model: r.model,
        mode: tools ? "war-room" : "one-shot",
        tests: inc.work.filter((e) => e.tool === "test_plan").length,
        turns: r.turns,
        costUsd: r.costUsd,
      });
      return r;
    })
    .catch((e) => {
      stopTail();
      if (cur === inc) status("planner", "failed", { error: String(e?.message ?? e).slice(0, 200) });
      return null;
    });
}

// RUN's own events drive the agents. Only while RUN is on: the rewind replay (RUN off) has no bodyguard.
onEmit((kind, data) => {
  if (kind === "post") {
    if (data.copycat) return; // a copycat is part of this incident's attack, not a new incident
    if (!state.world.safety || !state.preHeadline) return;
    if (cur && cur.headline.text === data.text) return; // the same headline again (rewind replay)
    cur = {
      id: ++seq, headline: { text: String(data.text ?? ""), poster: String(data.poster ?? "") },
      trace: null, spike: null, trust: null, redteam: null, redteamResult: null, planner: null, plannerResult: null, tested: [], decision: null,
      results: [], depositors: {}, reported: false, work: [],
    };
    startRedTeam(cur);
  } else if (!cur || !state.world.safety) {
    return;
  } else if (kind === "spike" && data.detected) {
    cur.spike = data;
  } else if (kind === "trace") {
    cur.trace = data;
    startInvestigator(cur);
  } else if (kind === "trust" && !cur.planner) {
    cur.trust = data as unknown as TrustData;
    startPlanner(cur);
  } else if (kind === "futures_complete") {
    onFuturesComplete(cur, data);
  } else if (kind === "depositor_agent" && data.decision) {
    cur.depositors[String(data.id)] = { name: String(data.name), decision: String(data.decision), verified: data.verified === true };
  } else if (kind === "attestation" && !cur.reported) {
    // The defense is applied and signed. Give the depositor agents time to look again, then write the report.
    cur.reported = true;
    const inc = cur;
    setTimeout(() => { if (cur === inc) void report(inc); }, REPORT_DELAY_MS());
  }
});

/** How long after the defense the report is written (the depositor agents' second look takes up to ~10 s). */
export const REPORT_DELAY_MS = () => envMs("REPORT_DELAY_MS", 10_000);

export function incidentFacts(inc: Incident): IncidentFacts {
  return {
    headline: inc.headline.text,
    trustScore: inc.trust?.score ?? null,
    verdict: inc.trust?.verdict ?? null,
    redTeam: inc.redteamResult ? [inc.redteamResult.rumor_worse, ...inc.redteamResult.second_headline].map((r) => r.text) : [],
    tested: inc.results.map((r) => ({ label: r.label, source: inc.tested.find((p) => p.id === r.id)?.source ?? "playbook", survived: r.survived, worlds: r.worlds, keptPct: r.keptPct ?? r.cashPct })),
    applied: inc.decision ? { label: inc.decision.plan?.label ?? "Recall + Brake", source: inc.decision.plan?.source ?? "playbook", reason: inc.decision.reason } : null,
    refused: (inc.plannerResult?.rejected ?? []).map((r) => ({ label: r.label, reason: r.reason })),
    depositors: Object.values(inc.depositors),
    investigation: inc.investigation ? { originPoster: inc.investigation.originPoster, verdict: inc.investigation.verdict, confidence: inc.investigation.confidence } : null,
  };
}

async function report(inc: Incident) {
  const facts = incidentFacts(inc);
  let r: Report;
  if (!agentEnabled()) r = templateReport(facts);
  else {
    status("reporter", "thinking");
    try {
      r = await writeReport(facts);
      status("reporter", r.source === "agent" ? "done" : "refused", { ms: r.ms, model: r.model, reason: r.refusedBecause });
    } catch (e: any) {
      r = templateReport(facts);
      status("reporter", "failed", { error: String(e?.message ?? e).slice(0, 200) });
    }
  }
  if (cur !== inc) return;
  emit("incident_report", { ...r });
  if (agentEnabled() && r.source === "agent") rememberLesson(inc.headline.text, r.lesson);
}

/** True when run_futures has agents to wait for (a live incident with RUN on); otherwise it starts at once, as before. */
export const agentsInPlay = () => agentEnabled() && !!cur && state.world.safety;

const settleWithin = <T>(p: Promise<T> | null, ms: number): Promise<T | null> =>
  p ? Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]) : Promise.resolve(null);

/**
 * The futures' columns and follow-up headlines. Waits up to AGENT_WAIT_MS for agents still thinking. With agent plans:
 * [Do nothing, Recall + Brake, ...agent plans] (topped up with playbook moves to 5 columns). Without: undefined (the
 * engine runs the five playbook moves, as before).
 */
export async function futuresOptions(): Promise<{ plans?: DefensePlan[]; scenarioRumors?: { rumor_worse?: ScenarioRumor; second_headline?: ScenarioRumor[] } } | undefined> {
  const inc = cur;
  if (!inc || !state.world.safety) return undefined;
  // If RUN's trust beat never came (it did not finish yet), plan from what there is now.
  if (!inc.planner && agentEnabled()) startPlanner(inc);
  const wait = AGENT_WAIT_MS();
  const [plan, red] = await Promise.all([settleWithin(inc.planner, wait), settleWithin(inc.redteam, wait)]);
  if (cur !== inc) return undefined;
  if (inc.planner && !plan) status("planner", "failed", { error: `no plans after ${wait} ms: running the playbook` });
  const book = await playbook();
  const scenarioRumors = red ? { rumor_worse: red.rumor_worse, second_headline: red.second_headline } : undefined;
  const agentPlans = plan?.plans ?? [];
  if (!book) return undefined;
  if (!agentPlans.length) {
    inc.tested = Object.values(book);
    return scenarioRumors ? { plans: inc.tested, scenarioRumors } : undefined;
  }
  const cols: DefensePlan[] = [book.do_nothing!, book.recall_brake!, ...agentPlans.slice(0, 3)];
  for (const id of ["brake_only", "raise_rate", "lie_guaranteed"]) if (cols.length < 5) cols.push(book[id]!);
  inc.tested = cols;
  return { plans: cols, scenarioRumors };
}

function onFuturesComplete(inc: Incident, d: Record<string, unknown>) {
  const results = (d.results as { id: string; label: string; survived: number; worlds: number; cashPct: number; keptPct?: number }[] | undefined) ?? [];
  const winner = results.find((r) => r.id === d.winnerId);
  // The plan applied is the one that was tested, from our own list: never a plan object echoed back from elsewhere.
  const plan = inc.tested.find((p) => p.id === d.winnerId) ?? null;
  inc.results = results;
  const simulated = d.simulated === true || d.mode === "fallback" && !results.length;
  inc.decision = {
    plan: simulated ? null : plan,
    label: String(d.winner ?? plan?.label ?? "Recall + Brake"),
    source: plan?.source ?? "playbook",
    reason: winner
      ? `survived ${winner.survived}/${winner.worlds} futures, kept ${winner.keptPct ?? winner.cashPct}% of the bank on average (cash ${winner.cashPct}%)` + (plan?.rationale ? `. Agent's reason: ${plan.rationale}` : "")
      : "futures did not report results: playbook default",
  };
  if (agentEnabled()) rememberIncident({
    at: new Date().toISOString(),
    headline: inc.headline.text,
    trustScore: inc.trust?.score ?? null,
    chosen: inc.decision.label,
    plans: results.map((r) => {
      const p = inc.tested.find((x) => x.id === r.id);
      return { label: r.label, source: p?.source ?? "playbook", survived: r.survived, worlds: r.worlds, cashPct: r.cashPct, keptPct: r.keptPct, summary: p ? describePlan(p) : "" };
    }),
    rejected: (inc.plannerResult?.rejected ?? []).map((r) => ({ label: r.label, reason: r.reason })),
  });
}

/** What apply_defense should do: the futures winner, or null for the playbook default (sim.applyDefense). */
export function decision() {
  return cur?.decision ?? null;
}

/** The statement the Honesty Gate refused from the defense agent, if any (the BLOCKED beat shows it instead of the canned claim). */
export function refusedStatement(): { label: string; text: string; reason: string; rewrite: string; rule?: string } | null {
  return cur?.plannerResult?.rejected[0] ?? null;
}

/** What the incident commander may read about the live incident (server/src/commander.ts get_status). */
export function incidentStatus() {
  const inc = cur;
  if (!inc) return null;
  return {
    headline: inc.headline.text,
    trust: inc.trust ? { score: inc.trust.score, verdict: inc.trust.verdict } : null,
    spike: inc.spike ? { multiple: inc.spike.multiple ?? null } : null,
    patientZero: inc.trace ? { panicked: inc.trace.panicked ?? null } : null,
    redTeam: inc.redteamResult ? "ready" : inc.redteam ? "writing" : "not started",
    investigator: inc.investigation
      ? { origin: `${inc.investigation.originPostId} by ${inc.investigation.originPoster}`, verdict: inc.investigation.verdict, confidence: inc.investigation.confidence, disagreesWithTrustScore: inc.investigation.disagreesWithTrustScore }
      : inc.investigating ? "investigating" : "not started",
    defenseAgent: inc.plannerResult
      ? { status: "ready", plans: inc.plannerResult.plans.map((p) => p.label), refused: inc.plannerResult.rejected.map((r) => r.label), draftsTested: inc.work.filter((e) => e.tool === "test_plan").length }
      : { status: inc.planner ? "working" : "not started", draftsTested: inc.work.filter((e) => e.tool === "test_plan").length },
    futures: inc.results.length ? inc.results.map((r) => ({ plan: r.label, survived: `${r.survived}/${r.worlds}`, keptPct: r.keptPct ?? r.cashPct })) : null,
    decision: inc.decision ? { plan: inc.decision.label, reason: inc.decision.reason } : null,
  };
}

/** For tests. */
export const _current = () => cur;
export type { World };
