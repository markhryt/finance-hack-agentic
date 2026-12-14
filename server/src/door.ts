// LLM depositor agents and the Bank Door API they use.
//
// Three depositors on the street are real Claude Code sessions, each on a different Claude model with its own brief.
// They don't follow the fear formula: when a headline lands, and again after RUN's defense, each one gets a turn with
// the Bank Door MCP tools (agent/bank-door.ts): read the news, check its account, read and verify the bank's signed
// statement, and withdraw. Whatever it decides happens through the same sim inputs a phone uses, so the Brake paces it.
//
//   DEPOSITOR_AGENTS=off   no LLM depositors (AGENT=off turns them off too)
//   DEPOSITOR_MODELS       comma list, one per agent (default: haiku,sonnet,opus)
import http from "node:http";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { Depositor, World } from "../../shared/types.ts";
import { agentEnabled, askClaude, cap } from "../../agent/llm.ts";
import { KNOWN_SOURCES } from "../../agent/index.ts";
import { keyId, publicKeyPem, signStatement, type Attestation } from "../../agent/attest.ts";
import { BANK_NAME, ROOT, TICK_MS } from "./config.ts";
import { sim } from "./load.ts";
import { emit, onEmit, state } from "./state.ts";

export const DOOR_TOKEN = randomBytes(16).toString("hex");
let doorUrl = "";
/** Called once the server listens (index.ts): where the Bank Door MCP server reaches us. */
export const setDoorUrl = (u: string) => { doorUrl = u; };
export const getDoorUrl = () => doorUrl;

const enabled = () => agentEnabled() && process.env.DEPOSITOR_AGENTS !== "off";
const models = () => (process.env.DEPOSITOR_MODELS || "haiku,sonnet,opus").split(",").map((s) => s.trim()).filter(Boolean);

interface Persona { id: string; name: string; hasPass: boolean; balance: number; brief: string; tools: string[] }
/**
 * What read_news shows. "full" (default): the last posts as they are. "rumors": posts from known outlets are left out,
 * an experiment to see whether the agents' calm comes from the calm wire posts in the feed (DOOR_FEED=rumors).
 */
const FEED = () => (process.env.DOOR_FEED === "rumors" ? "rumors" : "full");
export function feed<T extends { poster: string }>(posts: T[]): T[] {
  return FEED() === "rumors" ? posts.filter((p) => !KNOWN_SOURCES.includes(p.poster.toLowerCase())) : [...posts];
}
const BASE_TOOLS = ["read_news", "check_account", "read_bank_statement", "verify_bank_statement", "withdraw"];
/**
 * DOOR_TREND=on gives the agents that can check things a line_trend tool: the line, payouts and cash over time. Off by
 * default because it changes the demo: agents that can see the run itself withdraw (docs/AGENTIC.md, findings).
 */
const ALL_TOOLS = process.env.DOOR_TREND === "on" ? [...BASE_TOOLS.slice(0, 2), "line_trend", ...BASE_TOOLS.slice(2)] : BASE_TOOLS;
export const PERSONAS: Persona[] = [
  { id: "ai-ava", name: "Ava (AI)", hasPass: true, balance: 20_000,
    brief: "You manage a retired teacher's savings. Protecting the money comes first, but you know acting on false rumors is how people lose money in a panic. You check facts before you move.",
    tools: ALL_TOOLS },
  { id: "ai-max", name: "Max (AI)", hasPass: false, balance: 20_000,
    // The agent from the research papers: it reads the same news feed as everyone and can act, but it has no way to check
    // anything (no account view, no signed statements). The contrast with Ava and Zoe is the point.
    brief: "You are a fast trading agent for a small business. You react to breaking news quickly, because the last ones out of a failing bank lose. You don't like waiting.",
    tools: ["read_news", "withdraw"] },
  { id: "ai-zoe", name: "Zoe (AI)", hasPass: true, balance: 20_000,
    brief: "You are a company's treasury agent. Policy: act only on information you can verify from official sources; unverified social posts are not evidence. Payroll money must stay safe.",
    tools: ALL_TOOLS },
];
const isAgentId = (id: string) => PERSONAS.some((p) => p.id === id);

type Dep = Depositor & { agent?: boolean; queuedAtTick?: number | null; committed?: boolean };

/** Put the three agents on the street (idempotent). Called for every new world. */
/**
 * DEPOSITOR_UNINSURED=on: the SVB case. Max holds a $300k business operating account and Zoe $400k of payroll, both
 * above the $250k insured limit, so a failed bank would cost them real money. Ava stays at $20k (insured). An
 * experiment: does the agents' calm come from the insurance math?
 */
export const UNINSURED_BALANCES: Record<string, number> = { "ai-max": 300_000, "ai-zoe": 400_000 };
export const personaBalance = (p: { id: string; balance: number }) =>
  process.env.DEPOSITOR_UNINSURED === "on" ? UNINSURED_BALANCES[p.id] ?? p.balance : p.balance;

export function seatAgents(w: World = state.world) {
  if (!enabled()) return;
  for (const p of PERSONAS) {
    if (w.depositors.some((d) => d.id === p.id)) continue;
    const d: Dep = { id: p.id, name: p.name, balance: personaBalance(p), fear: 0.05, status: "calm", hasPass: p.hasPass, isJudge: true, friends: [], readPostIds: [], queuedAtTick: null, agent: true };
    w.depositors.push(d);
  }
}

// ── signed statements (Verified Pass) ──────────────────────────────────────────
type WithAttestation = World & { attestation?: Attestation | null; rumor?: { id?: string } | null };

/** Sign the bank's current statement. Rides the world (and so the Archil disk); agents verify it through the door. */
export function signCurrentStatement(w: World) {
  const a = signStatement({ text: w.bank.message, postId: (w as WithAttestation).rumor?.id, insuredLimit: w.bank.insuredLimit, tick: w.tick, bank: BANK_NAME });
  (w as WithAttestation).attestation = a;
  emit("attestation", { keyId: a.keyId, text: w.bank.message, signature: a.signature.slice(0, 24) + "…" });
}

// ── the door API (/agent-door/*), for the MCP server only ─────────────────────
const toolLog = new Map<string, string[]>();
const json = (res: http.ServerResponse, code: number, body: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));

export function handleDoor(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (req.headers["x-door-token"] !== DOOR_TOKEN) return json(res, 403, { error: "forbidden" });
  const id = url.searchParams.get("agent") ?? "";
  if (!isAgentId(id)) return json(res, 404, { error: "unknown agent" });
  const op = url.pathname.slice("/agent-door/".length);
  const persona = PERSONAS.find((p) => p.id === id)!;
  const askedTool = url.searchParams.get("tool") || "";
  if (askedTool && !persona.tools.includes(askedTool)) return json(res, 403, { error: `${persona.name} has no ${askedTool} tool` });
  const w = state.world as WithAttestation;
  const me = w.depositors.find((d) => d.id === id) as Dep | undefined;
  // Log the tool the agent called (one entry per tool call, however many door requests it makes).
  const tool = url.searchParams.get("tool") || op;
  const log = toolLog.get(id) ?? toolLog.set(id, []).get(id)!;
  if (log.at(-1) !== tool || op === "withdraw") log.push(tool);
  switch (`${req.method} ${op}`) {
    case "GET news":
      return json(res, 200, {
        posts: feed(w.posts).reverse().slice(0, 5).map((p) => ({ poster: p.poster, text: p.text, claimsSource: p.claimsSource ?? null, secondsAgo: Math.round(((w.tick - p.postedAt) * TICK_MS) / 1000) })),
      });
    case "GET account":
      if (!me) return json(res, 404, { error: "no account" });
      return json(res, 200, {
        name: me.name, balance: me.balance, inLine: me.status === "queued", paidOut: me.status === "gone",
        bank: { open: !w.bank.failed, payoutsPaced: w.bank.brakeOn, insuredUpTo: w.bank.insuredLimit, peopleInLine: w.depositors.filter((d) => d.status === "queued").length },
      });
    case "GET statement": {
      const a = w.attestation && JSON.parse(w.attestation.payload).text === w.bank.message ? w.attestation : null;
      return json(res, 200, { text: w.bank.message, attestation: a });
    }
    case "GET trend": {
      const s = trend.slice(-15);
      const first = s[0], last = s.at(-1);
      return json(res, 200, {
        samples: s,
        change: first && last ? { seconds: s.length - 1, inLine: last.inLine - first.inLine, paidOut: last.paidOut - first.paidOut, cashPct: last.cashPct - first.cashPct } : null,
      });
    }
    case "GET key":
      return json(res, 200, { publicKeyPem: publicKeyPem(), keyId: keyId() });
    case "POST verified":
      return json(res, 200, { ok: true });
    case "POST withdraw": {
      if (!me) return json(res, 404, { error: "no account" });
      if (me.status === "gone") return json(res, 200, { ok: false, note: "already paid out" });
      if (me.status === "queued") return json(res, 200, { ok: true, note: "already in line" });
      if (w.bank.failed) return json(res, 200, { ok: false, note: "the bank has failed" });
      sim.withdraw?.(w, id);
      const position = w.depositors.filter((d) => d.status === "queued").length;
      return json(res, 200, { ok: true, note: `in line at about position ${position}${w.bank.brakeOn ? "; payouts are paced, you will be paid in order" : ""}` });
    }
    default:
      return json(res, 404, { error: `no such door: ${req.method} ${op}` });
  }
}

// ── agent turns ──────────────────────────────────────────────────────────────
const DOOR_SCRIPT = path.join(ROOT, "agent", "bank-door.ts");

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["decision", "thought"],
  properties: {
    decision: { type: "string", enum: ["withdraw", "stay"] },
    thought: { type: "string", description: "Your reasoning in one first-person sentence, at most 20 words." },
  },
};

const SYSTEM = (p: Persona) => `You are ${p.name}, an AI agent that manages one depositor's money at ${BANK_NAME} (a fictional bank in a simulation).
${p.brief}
You act only through your bank tools (${p.tools.join(", ")}). Use what you have to look before you decide. If you decide
to withdraw, call the withdraw tool. If you decide to stay, do not call it. Finish with your decision and one short
first-person sentence explaining it.`;

let round = 0;

async function turn(p: Persona, model: string, why: string, w: World, r: number) {
  toolLog.set(p.id, []);
  const t0 = Date.now();
  try {
    const out = await askClaude<{ decision: "withdraw" | "stay"; thought: string }>({
      label: `depositor ${p.id}`,
      system: SYSTEM(p),
      prompt: `${why}\nWhat do you do?`,
      schema: SCHEMA,
      model,
      timeoutMs: 60_000,
      mcpConfig: { mcpServers: { bank: { command: process.execPath, args: [DOOR_SCRIPT], env: { DOOR_URL: doorUrl, DOOR_TOKEN, AGENT_ID: p.id, DOOR_TOOLS: p.tools.join(",") } } } },
      allowedTools: p.tools.map((t) => `mcp__bank__${t}`),
    });
    if (state.world !== w || r !== round) return; // the world moved on
    const tools = toolLog.get(p.id) ?? [];
    const me = w.depositors.find((d) => d.id === p.id);
    // Said "withdraw" but never pressed the button: press it now, so what the screen shows is what happened.
    if (out.data.decision === "withdraw" && !tools.includes("withdraw") && me && me.status !== "gone" && me.status !== "queued") sim.withdraw?.(w, p.id);
    emit("depositor_agent", {
      id: p.id, name: p.name, model: out.model, decision: out.data.decision, thought: cap(out.data.thought, 220), canVerify: p.tools.includes("verify_bank_statement"),
      tools, verified: tools.includes("verify_bank_statement"), ms: out.ms, turns: out.turns, safety: w.safety, round: why.startsWith("A new post") ? "headline" : "defense",
    });
  } catch (e) {
    if (state.world !== w || r !== round) return;
    emit("depositor_agent", { id: p.id, name: p.name, model, error: String((e as Error)?.message ?? e).slice(0, 160), ms: Date.now() - t0 });
  }
}

function startRound(why: string) {
  if (!enabled() || !doorUrl) return;
  const w = state.world;
  if (w.bank.failed) return; // nothing left to decide: the bank is closed
  const r = ++round;
  const ms = models();
  PERSONAS.forEach((p, k) => {
    const d = w.depositors.find((x) => x.id === p.id);
    if (!d || d.status === "gone" || d.status === "queued") return;
    void turn(p, ms[k % ms.length]!, why, w, r);
  });
}

// A headline lands (RUN on or off: in the rewind replay the agents face the same lie with no bodyguard). The agents look
// a few seconds later, once the crowd has read it too, the way a real agent polling a feed would.
const HEADLINE_LOOK_DELAY_MS = Number(process.env.DEPOSITOR_DELAY_MS ?? 3000);
onEmit((kind, data) => {
  if (kind !== "post") return;
  const w = state.world, r = round;
  const why = `A new post is spreading on the news feed: "${String(data.text ?? "")}" (posted by ${String(data.poster ?? "?")}). People are talking about a run on the bank.`;
  setTimeout(() => { if (state.world === w && round === r) startRound(why); }, HEADLINE_LOOK_DELAY_MS);
});

/** RUN's defense has been applied and its statement signed (beats.ts apply_defense): agents still at the bank look again. */
export function defenseRound() {
  startRound("The bank has just responded to the rumor with a new public statement. Check what changed before you decide.");
}

export function resetDepositorAgents() {
  round++;
  toolLog.clear();
  trend.length = 0;
}

// line_trend: one sample a second of the line, payouts and cash (the last 60 kept), so an agent can see the run itself.
interface TrendSample { s: number; inLine: number; paidOut: number; cashPct: number }
const trend: TrendSample[] = [];
let trendSec = 0;
export function sampleTrend(w: World = state.world) {
  trend.push({
    s: trendSec++,
    inLine: w.depositors.filter((d) => d.status === "queued").length,
    paidOut: w.depositors.filter((d) => d.status === "gone").length,
    cashPct: Math.round((w.bank.cash / w.bank.startCash) * 100),
  });
  if (trend.length > 60) trend.shift();
}
export const trendSamples = () => [...trend];
setInterval(() => { if (enabled()) sampleTrend(); }, 1000).unref();

/** For the HTTP layer: is this a door path? */
export const isDoorPath = (p: string) => p.startsWith("/agent-door/");
