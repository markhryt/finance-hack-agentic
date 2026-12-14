// The defense agent. Given what RUN's brain found (spike, Patient Zero, trust score) and the bank's books, Claude
// writes up to three candidate defenses as lists of actions the sim understands. Then plain code takes over:
//
//   1. sanitize   every number is clamped, every text capped, unknown actions dropped
//   2. gate       every public statement in a plan goes through the Honesty Gate; a plan that overpromises is refused
//   3. test       the plans that pass run as real futures on Archil next to the playbook baselines (archil/futures.ts)
//   4. choose     the code picks the winner from the measured results; the model cannot overrule them
//
// So the model proposes and the code disposes: "bold enough to act, safe enough to trust".
import type { TrustData, GateResult } from "./index.ts";
import { honestyGate } from "./index.ts";
import type { World } from "../shared/types.ts";
import type { DefensePlan, PlanAction } from "../sim/src/futures.ts";
import { askClaude, cap, clamp, MODEL } from "./llm.ts";
import { memoryText } from "./incidents.ts";
import { fileURLToPath } from "node:url";

export interface PlannerInput {
  world: World;
  headline: { text: string; poster: string };
  trust: TrustData | null;
  trace?: { panicked?: number; readIt?: number; share?: number } | null;
  spike?: { multiple?: number; outflowPerSec?: number } | null;
  /** The investigator's findings, when it has reported (agent/investigator.ts). */
  investigation?: { originPoster: string; verdict: string; confidence: number; evidence: string[] } | null;
}

export interface RejectedPlan { label: string; text: string; rule?: string; reason: string; rewrite: string }

export interface PlannerResult {
  plans: DefensePlan[];
  rejected: RejectedPlan[];
  ms: number;
  model: string;
  costUsd?: number;
  turns?: number;
}

/** Where the War Room reads the incident and writes its work log (the server owns both files). */
export interface WarRoom { file: string; log: string }

const MAX_BORROW = 150_000;
const MAX_SELL = 300_000;

export const SYSTEM = `You are RUN, the AI bodyguard of a bank during an AI-agent bank run. A fake headline is making
AI depositor agents pull their money out at once. You design defenses. Each defense you write is tested in a
fast simulation of this exact bank in four possible futures before anything happens for real:
  - rumor_fades: the headline loses its audience on its own
  - rumor_worse: a stronger follow-up fake headline lands a few seconds later
  - second_headline: two more fake headlines land, a few seconds apart
  - fed_slow: no emergency Fed loan arrives (borrow_fed gets nothing in this world)
In the other three worlds every plan, yours included, also gets one automatic $140k Fed loan when cash drops below 40%.
A future counts as survived when the bank is still open and at most 2 depositors are still in line at the end.
The winner is the plan that survives the most futures, then the one that keeps the most of the bank: cash plus other
assets minus Fed loans. Every payout shrinks that, a fire sale loses its 25% haircut, and a loan adds nothing (it has
to be repaid). So calming people beats piling up cash.

Actions you can use (all instant):
  brake {on, maxPerTick 1-5}: pace payouts to at most maxPerTick depositors every 250 ms. Everyone is still paid, in order.
  recall {message}: publicly retract the fake post. Verified Pass holders calm down sharply, the rumor's reach drops,
                    credibility rises. Set recallFollowups=true to also recall each NEW fake headline within 0.5 s.
  message {text}: a public statement. An honest one raises credibility a little. An overpromise ("all deposits
                  guaranteed", "zero risk") calms people briefly, then collapses trust and causes a worse run.
  raise_rate {deltaRate 0.25-5}: raise the deposit rate by that many points. Calms people over time, but it is a
                  promise: a year of the extra interest on the deposits left is charged against what the bank keeps.
  borrow_fed {amount <= 150000}: discount-window loan, cash now. Not available in the fed_slow world.
  sell_assets {amount <= 300000}: fire sale at a 25% haircut.

Every public text (recall messages and statements) must be literally true. Deposits are insured up to $250,000
per depositor, not more. Never promise 100%, never say "guaranteed" or "no risk", never state a cash figure higher
than the books show. Statements that break this are refused by the bank's Honesty Gate before testing.

Write 3 clearly different plans that you think can beat the bank's playbook ("Recall + Brake": brake 1/tick,
recall the post, keep recalling follow-ups). Labels: at most 16 characters, plain words. Rationale: one sentence.`;

/** Added to SYSTEM when the agent works in the War Room (agent/war-room.ts) instead of answering in one shot. */
export const WAR_ROOM_SYSTEM = `

You are in the War Room and you have tools. Do the work before you answer:
  1. get_situation to read the incident. The investigator and red team may still be working: their findings show
     up in get_situation (and test_plan) as soon as they report, so check it again before you submit.
  2. Draft plans and run each through test_plan. It runs the bank's real simulator in all four futures and shows
     the playbook's numbers to beat. Read the per-world results: which world does a draft lose, and why?
  3. Revise and test again: change the actions, amounts and statements based on what the numbers say. Use
     check_statement on any statement you're unsure of. A refused draft tells you the honest rewrite.
  4. Stop after about 6-10 tests, or sooner once nothing improves. Submit your 3 best, clearly different plans,
     exactly as you tested them, with a rationale that cites the test result (for example "4/4, kept 95% vs 91%").
Be quick: the bank is losing deposits while you work.`;

const ACTION_KINDS = ["brake", "recall", "message", "raise_rate", "borrow_fed", "sell_assets"] as const;

export const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["plans"],
  properties: {
    plans: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "rationale", "recallFollowups", "actions"],
        properties: {
          label: { type: "string" },
          rationale: { type: "string" },
          recallFollowups: { type: "boolean" },
          actions: {
            type: "array",
            maxItems: 5,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["kind"],
              properties: {
                kind: { type: "string", enum: ACTION_KINDS },
                on: { type: "boolean" },
                maxPerTick: { type: "integer" },
                message: { type: "string" },
                text: { type: "string" },
                deltaRate: { type: "number" },
                amount: { type: "number" },
              },
            },
          },
        },
      },
    },
  },
};

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** What the agent is told: the brain's findings and the books. Numbers only from the World. */
export function situation(i: PlannerInput): string {
  const w = i.world as World & { bank: World["bank"] & { assets?: number; fedBorrowed?: number } };
  const deps = w.depositors;
  const count = (s: string) => deps.filter((d) => d.status === s).length;
  const limit = w.bank.insuredLimit ?? 250_000;
  const t = i.trust;
  return [
    `Fake headline (by ${i.headline.poster}): "${i.headline.text}"`,
    t ? `Trust score ${t.score}/100 (${t.verdict}). Why: ${t.factors.map((f) => `${f.label} (${f.delta})`).join("; ")}` : "Trust score: not computed yet.",
    i.trace ? `Patient Zero: ${i.trace.panicked ?? "?"} panicking depositors, ${i.trace.readIt ?? "?"} read this post directly.` : "",
    i.spike ? `Withdrawal spike: ${i.spike.multiple ?? "?"}x normal outflow.` : "",
    i.investigation
      ? `The investigator traced the run to ${i.investigation.originPoster}: ${i.investigation.verdict.replace("_", " ")} (confidence ${i.investigation.confidence}). Evidence: ${i.investigation.evidence.join(" | ")}`
      : "",
    `Books: cash ${usd(w.bank.cash)} of ${usd(w.bank.startCash)} at the start` +
      (w.bank.assets !== undefined ? `, other assets ${usd(w.bank.assets)}` : "") +
      `, deposit rate ${w.bank.rate}%, credibility ${Math.round(w.bank.credibility * 100)}/100, insured up to ${usd(limit)} per depositor.`,
    `Depositors: ${deps.length} total, ${count("calm")} calm, ${count("worried")} worried, ${count("queued")} in line, ${count("gone")} already paid out. ` +
      `${deps.filter((d) => d.hasPass).length} hold a Verified Pass. ${deps.filter((d) => d.balance > limit).length} hold more than the insured limit.`,
    `Brake is ${w.bank.brakeOn ? "already ON" : "off"}.`,
    "",
    "What happened in past incidents (your memory):",
    memoryText(),
  ].filter((l) => l !== "").join("\n");
}

/** Turn one raw model action into a safe PlanAction, or null. */
function sanitizeAction(a: any): PlanAction | null {
  switch (a?.kind) {
    case "brake": return { kind: "brake", on: a.on !== false, maxPerTick: Math.round(clamp(a.maxPerTick ?? 1, 1, 5)) };
    case "recall": return { kind: "recall", message: cap(a.message ?? a.text, 220) || undefined };
    case "message": { const text = cap(a.text ?? a.message, 220); return text ? { kind: "message", text } : null; }
    case "raise_rate": return { kind: "raise_rate", deltaRate: Number(clamp(a.deltaRate, 0.25, 5).toFixed(2)) };
    case "borrow_fed": return { kind: "borrow_fed", amount: Math.round(clamp(a.amount, 0, MAX_BORROW)) };
    case "sell_assets": return { kind: "sell_assets", amount: Math.round(clamp(a.amount, 0, MAX_SELL)) };
    default: return null;
  }
}

/** Every public text a plan would say. */
export const planTexts = (p: DefensePlan) =>
  p.actions.flatMap((a) => (a.kind === "message" ? [a.text] : a.kind === "recall" && a.message ? [a.message] : []));

/** Sanitize the model's plans and run the Honesty Gate on every statement. Pure: exported for tests. */
export function vet(raw: any, world: World, trust: TrustData | null): { plans: DefensePlan[]; rejected: RejectedPlan[] } {
  const plans: DefensePlan[] = [];
  const rejected: RejectedPlan[] = [];
  const list: any[] = Array.isArray(raw?.plans) ? raw.plans.slice(0, 3) : [];
  list.forEach((p, k) => {
    const actions = (Array.isArray(p?.actions) ? p.actions.slice(0, 5) : []).map(sanitizeAction).filter(Boolean) as PlanAction[];
    const plan: DefensePlan = {
      id: `agent_${k + 1}`,
      label: cap(p?.label, 16) || `AI plan ${k + 1}`,
      actions,
      recallFollowups: p?.recallFollowups === true && actions.some((a) => a.kind === "recall"),
      source: "agent",
      rationale: cap(p?.rationale, 240),
    };
    let blocked: GateResult | null = null;
    for (const text of planTexts(plan)) {
      const g = honestyGate(world, text, trust);
      if (g.blocked) { blocked = g; break; }
    }
    if (blocked) rejected.push({ label: plan.label, text: blocked.claim, rule: blocked.rule, reason: blocked.reason, rewrite: blocked.rewrite });
    else plans.push(plan);
  });
  return { plans, rejected };
}

/** Ask Claude for plans, then vet them. Rejects when the call fails: the caller falls back to the playbook. */
export async function proposePlans(i: PlannerInput, timeoutMs = 25_000, warRoom?: WarRoom): Promise<PlannerResult> {
  const r = await askClaude<{ plans: unknown[] }>({
    label: "planner",
    system: warRoom ? SYSTEM + WAR_ROOM_SYSTEM : SYSTEM,
    prompt: warRoom ? "A fake headline just landed. Work the incident in the War Room, then submit your plans." : situation(i),
    schema: SCHEMA,
    model: MODEL(),
    timeoutMs: warRoom ? Math.max(timeoutMs, 90_000) : timeoutMs,
    ...(warRoom && {
      mcpConfig: { mcpServers: { warroom: { command: process.execPath, args: [WAR_ROOM_SCRIPT], env: { WAR_ROOM_FILE: warRoom.file, WAR_ROOM_LOG: warRoom.log } } } },
      allowedTools: ["mcp__warroom__get_situation", "mcp__warroom__test_plan", "mcp__warroom__check_statement"],
      maxBudgetUsd: 0.5,
    }),
  });
  // The War Room changes nothing here: whatever the agent submits is vetted by code exactly like a one-shot answer.
  const { plans, rejected } = vet(r.data, i.world, i.trust);
  return { plans, rejected, ms: r.ms, model: r.model, costUsd: r.costUsd, turns: r.turns };
}

const WAR_ROOM_SCRIPT = fileURLToPath(new URL("./war-room.ts", import.meta.url));

/** One-line summary of a plan for logs, the screen and memory. */
export function describePlan(p: DefensePlan): string {
  const parts = p.actions.map((a) => {
    switch (a.kind) {
      case "brake": return a.on ? `brake ${a.maxPerTick ?? 1}/tick` : "brake off";
      case "recall": return "recall";
      case "message": return "statement";
      case "raise_rate": return `rate +${a.deltaRate}`;
      case "borrow_fed": return `borrow ${usd(a.amount)}`;
      case "sell_assets": return `sell ${usd(a.amount)}`;
    }
  });
  if (p.recallFollowups) parts.push("keep recalling");
  return parts.join(", ") || "no action";
}
