// The incident commander (COMMANDER=on): a Claude agent that runs the response itself instead of an operator clicking
// the beats. When a fake headline lands it gets three tools (agent/commander-tools.ts, MCP) and works the incident:
//
//   get_status   the live incident: bank, crowd, RUN's findings, the defense agent's progress, futures, decision
//   wait_for     block until something happens (the defense agent's plans, the futures, ...) or a timeout
//   run_beat     fire one response beat, with a reason that goes on screen: run_futures, trigger_blocked,
//                apply_defense, show_diff
//
// The commander decides WHEN to act and narrates WHY. Code decides what it may do (the guardrails below, enforced
// here, not in the prompt): only those four beats; each at most once per incident; the BLOCKED stamp and the defense
// only after the futures have reported; never with RUN off, never after the bank failed, never in someone else's
// incident. Reset, rewind and the kill test stay with the humans. Each session is capped in time and dollars.
import http from "node:http";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { OpMsg } from "../../shared/types.ts";
import { agentEnabled, askClaude, cap } from "../../agent/llm.ts";
import { ROOT } from "./config.ts";
import { handleOp, onBeatAck, onBeatDropped } from "./beats.ts";
import { incidentStatus } from "./agents.ts";
import { getDoorUrl } from "./door.ts";
import { emit, onEmit, state } from "./state.ts";

export const commanderEnabled = () => process.env.COMMANDER === "on" && agentEnabled();
export const COMMAND_TOKEN = randomBytes(16).toString("hex");
const SCRIPT = path.join(ROOT, "agent", "commander-tools.ts");
const START_DELAY_MS = () => Number(process.env.COMMANDER_DELAY_MS ?? 1500);

export const BEATS = ["run_futures", "trigger_blocked", "apply_defense", "show_diff"] as const;
type Beat = (typeof BEATS)[number];

interface Session { id: number; world: unknown; done: Set<Beat>; seen: Set<string>; actions: number; startedAt: number }
let session: Session | null = null;
let seq = 0;
const waiters = new Set<{ kind: string; resolve: (ok: boolean) => void }>();

/** Why the commander may not fire this beat right now, or null when it may. Pure enough to test. */
export function refusal(beat: string, s: Session | null): string | null {
  if (!s) return "no incident in progress";
  if (state.world !== s.world) return "the world changed (reset or rewind): this incident is over";
  if (!(BEATS as readonly string[]).includes(beat)) return `not a commander beat: ${beat}. Allowed: ${BEATS.join(", ")}`;
  if (!state.world.safety) return "RUN is off";
  if (state.world.bank.failed) return "the bank has failed: nothing left to defend";
  if (s.done.has(beat as Beat)) return `${beat} already ran in this incident`;
  if ((beat === "trigger_blocked" || beat === "apply_defense") && !s.seen.has("futures_complete")) return `run the futures first: ${beat} waits for their result`;
  if (beat === "show_diff" && !s.done.has("apply_defense")) return "show_diff comes after the defense is applied";
  return null;
}

/** Fire one beat through the ordinary operator path and wait for its acknowledgement. */
function runBeat(beat: Beat, timeoutMs = 60_000): Promise<{ ok: boolean; ms?: number; error?: string }> {
  return new Promise((resolve) => {
    let finished = false;
    const end = (r: { ok: boolean; ms?: number; error?: string }) => { if (!finished) { finished = true; offAck(); offDrop(); clearTimeout(t); resolve(r); } };
    const offAck = onBeatAck((m) => {
      if (m.name !== beat) return;
      if (m.status === "done") end({ ok: true, ms: m.ms });
      else if (m.status === "failed") end({ ok: false, error: m.error ?? "failed" });
    });
    const offDrop = onBeatDropped((n) => { if (n === beat) end({ ok: false, error: "already queued or running" }); });
    const t = setTimeout(() => end({ ok: false, error: "no acknowledgement in time" }), timeoutMs);
    handleOp({ t: beat } as OpMsg);
  });
}

const json = (res: http.ServerResponse, code: number, body: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));

function status() {
  const w = state.world;
  const deps = w.depositors;
  return {
    secondsSinceHeadline: session ? Math.round((Date.now() - session.startedAt) / 1000) : null,
    bank: { open: !w.bank.failed, cashPct: Math.round((w.bank.cash / w.bank.startCash) * 100), brakeOn: w.bank.brakeOn, runIsOn: w.safety },
    crowd: { inLine: deps.filter((d) => d.status === "queued").length, worried: deps.filter((d) => d.status === "worried").length, paidOut: deps.filter((d) => d.status === "gone").length, total: deps.length },
    incident: incidentStatus(),
    beatsDone: session ? [...session.done] : [],
    beatsLeft: session ? BEATS.filter((b) => !session!.done.has(b)) : [],
  };
}

/** /agent-command/* for the commander's MCP server only (token-checked). */
export async function handleCommand(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (req.headers["x-command-token"] !== COMMAND_TOKEN) return json(res, 403, { error: "forbidden" });
  const op = url.pathname.slice("/agent-command/".length);
  const s = session;
  if (op === "status" && req.method === "GET") return json(res, 200, status());
  if (op === "wait" && req.method === "GET") {
    const kind = String(url.searchParams.get("for") ?? "");
    const secs = Math.min(45, Math.max(1, Number(url.searchParams.get("timeout")) || 20));
    if (!s) return json(res, 409, { error: "no incident in progress" });
    if (s.seen.has(kind)) return json(res, 200, { happened: true, status: status() });
    const ok = await new Promise<boolean>((resolve) => {
      const w = { kind, resolve };
      waiters.add(w);
      setTimeout(() => { if (waiters.delete(w)) resolve(false); }, secs * 1000);
    });
    return json(res, 200, { happened: ok, status: status() });
  }
  if (op === "beat" && req.method === "POST") {
    const beat = String(url.searchParams.get("name") ?? "");
    const why = cap(url.searchParams.get("why"), 200);
    if (s) s.actions++;
    const no = refusal(beat, s);
    if (no) {
      emit("commander", { action: beat, why, ok: false, refused: no });
      return json(res, 200, { ok: false, refused: no });
    }
    s!.done.add(beat as Beat); // claimed before it runs: a second call can't race it
    emit("commander", { action: beat, why, ok: null });
    const r = await runBeat(beat as Beat);
    if (!r.ok) s!.done.delete(beat as Beat); // it didn't happen: it may be tried again
    emit("commander", { action: beat, why, ok: r.ok, ms: r.ms, error: r.error });
    return json(res, 200, { ...r, status: status() });
  }
  return json(res, 404, { error: "unknown command" });
}
export const isCommandPath = (p: string) => p.startsWith("/agent-command/");

const SYSTEM = `You are RUN's incident commander, in a simulation with a fictional bank (First City Bank). A fake headline
has just started an AI-agent bank run. You run the bank's response yourself, through your tools, in this order:
  1. run_futures: tests the defense agent's plans against the playbook in 20 simulated futures. The defense agent
     is still working when you start: use wait_for "agent_plans" first (it can take 30 s), but don't wait past
     about 40 s after the headline, because the line keeps growing. Then run the futures.
  2. trigger_blocked: shows the Honesty Gate refusing a dishonest statement (the BLOCKED stamp). After the futures.
  3. apply_defense: applies the futures' winning plan (the code picks it, not you) and signs the statement.
  4. show_diff: shows what changed on the bank's shared disk.
Before each beat, check get_status. Give every run_beat a short, specific reason (it is shown on the big screen),
citing the numbers you saw (people in line, cash %, trust score, futures results). The code refuses a beat that is
out of order or already done, and tells you why. When all four are done, or the bank has failed, finish with a
two-sentence summary of what you did and why.`;

const SCHEMA = { type: "object", additionalProperties: false, required: ["summary"], properties: { summary: { type: "string" } } };

async function startSession() {
  if (session && state.world === session.world) return; // one commander per incident
  const s: Session = { id: ++seq, world: state.world, done: new Set(), seen: new Set(), actions: 0, startedAt: Date.now() };
  session = s;
  emit("commander", { status: "thinking" });
  try {
    const r = await askClaude<{ summary: string }>({
      label: "commander",
      system: SYSTEM,
      prompt: `A fake headline just landed: "${cap(incidentStatus()?.headline, 200)}". Take command.`,
      schema: SCHEMA,
      timeoutMs: Number(process.env.COMMANDER_TIMEOUT_MS ?? 180_000),
      mcpConfig: { mcpServers: { command: { command: process.execPath, args: [SCRIPT], env: { COMMAND_URL: getDoorUrl(), COMMAND_TOKEN } } } },
      allowedTools: ["mcp__command__get_status", "mcp__command__wait_for", "mcp__command__run_beat"],
      maxBudgetUsd: 0.75,
    });
    if (session === s) emit("commander", { status: "done", summary: cap(r.data.summary, 400), ms: r.ms, model: r.model, costUsd: r.costUsd, beats: [...s.done] });
  } catch (e: any) {
    if (session === s) emit("commander", { status: "failed", error: String(e?.message ?? e).slice(0, 200), beats: [...s.done] });
  }
}

/** Reset or rewind: the commander's incident is over (its next request is refused: the world changed). */
export function resetCommander() { session = null; for (const w of waiters) w.resolve(false); waiters.clear(); }

onEmit((kind, data) => {
  if (session) {
    session.seen.add(kind);
    for (const w of [...waiters]) if (w.kind === kind) { waiters.delete(w); w.resolve(true); }
  }
  if (kind === "post" && !data.copycat && commanderEnabled() && state.world.safety && state.preHeadline) {
    const w = state.world;
    setTimeout(() => { if (state.world === w) void startSession(); }, START_DELAY_MS());
  }
});
