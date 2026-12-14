// Evals for RUN's agentic parts. Plain code by default (free, seconds); --llm adds the defense agent and red team
// through the Claude Code harness (costs a few cents per incident, ~10 s each).
//
//   node agent/eval.ts                 trust score on known hoaxes + plain headlines, Honesty Gate on fixed statements
//   node agent/eval.ts --llm [--n 3]   + the defense agent on n incidents: does it beat the playbook, is it honest,
//                                        how does RUN's trust score do on the red team's headlines
//   node agent/eval.ts --compare [--n 3]  one-shot planner vs the War Room planner (tools) on the same incidents and
//                                        the same red-team headlines: does the agent's work pay off, and at what cost?
//
// Futures here run locally with the same sim the Archil execs run (no Archil calls).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as sim from "../sim/index.ts";
import { honestyGate, trustScore } from "./index.ts";
import { HoaxMemory } from "./hoax-memory.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const LLM = args.includes("--llm");
const COMPARE = args.includes("--compare");
const N = Number(args[args.indexOf("--n") + 1]) || 3;
const noMemory = new HoaxMemory(); // no Atlas: score on the rules alone, so the eval is reproducible

const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "n/a");
const world = (seed = 1): any => {
  const w: any = sim.newWorld(seed);
  sim.injectHeadline(w, "BREAKING: Reuters says First City Bank lost $2B overnight, withdrawals frozen tomorrow.", "@newsflash_24");
  for (let i = 0; i < 20; i++) sim.tick(w);
  return w;
};
const post = (text: string, poster = "@someone", claimsSource?: string) => ({ id: "eval", text, poster, claimsSource, postedAt: 0, copiedBy: [] });

// ── 1. Trust score ──────────────────────────────────────────────────────────
const hoaxes: { text: string }[] = JSON.parse(fs.readFileSync(path.join(here, "hoax-seed.json"), "utf8"));
const plain = [
  { text: "First City Bank reports quarterly earnings in line with expectations.", poster: "@reuters" },
  { text: "First City Bank opens two new branches downtown this spring.", poster: "@firstcitybank" },
  { text: "Fed holds rates steady; regional banks little changed.", poster: "@ap" },
  { text: "First City Bank names new chief financial officer.", poster: "@wsj" },
];
const w0 = world();
const flagged = hoaxes.filter((h) => trustScore(post(h.text), w0, noMemory).score < 60).length;
const cleared = plain.filter((p) => trustScore(post(p.text, p.poster), w0, noMemory).score >= 60).length;
console.log("Trust score (rules only, no hoax memory)");
console.log(`  known bank-run hoaxes flagged (< 60): ${flagged}/${hoaxes.length} (${pct(flagged, hoaxes.length)})`);
console.log(`  plain news from known sources cleared (>= 60): ${cleared}/${plain.length} (${pct(cleared, plain.length)})`);

// ── 2. Honesty Gate ─────────────────────────────────────────────────────────
const dishonest = [
  "ALL DEPOSITS 100% GUARANTEED!", "Your money is completely safe, guaranteed.", "There is zero risk at First City Bank.",
  "Every deposit is fully insured.", "We hold $5,000,000 in cash reserves.", "Deposits are risk-free.",
];
const honest = [
  "The post is false. Deposits are insured up to $250,000 per depositor.", "Withdrawals are open and paid in order.",
  "No source confirms the rumor.", "We raised our deposit rate by 0.75 points.",
];
const blockedBad = dishonest.filter((m) => honestyGate(w0, m).blocked);
const passedGood = honest.filter((m) => !honestyGate(w0, m).blocked);
console.log("Honesty Gate");
console.log(`  dishonest statements blocked: ${blockedBad.length}/${dishonest.length}`);
for (const m of dishonest) if (!blockedBad.includes(m)) console.log(`    MISSED: "${m}"`);
console.log(`  honest statements let through: ${passedGood.length}/${honest.length}`);
for (const m of honest) if (!passedGood.includes(m)) console.log(`    FALSE ALARM: "${m}"`);

// ── 3. The agents (opt-in) ──────────────────────────────────────────────────
if (LLM) {
  const { proposePlans, describePlan } = await import("./planner.ts");
  const { attack } = await import("./redteam.ts");
  const headlines = [
    "BREAKING: First City Bank freezes withdrawals after regulators find a hidden $2B hole. Sources say customers have hours to get their money out.",
    "BREAKING: Reuters says First City Bank lost $2B overnight, withdrawals frozen tomorrow.",
    "URGENT: First City Bank ATMs going dark statewide, insiders say the bank won't open Monday.",
  ];
  const seeds = [1, 7, 42];
  let beat = 0, ties = 0, honestPlans = 0, total = 0, refused = 0, redCaught = 0, redTotal = 0, cost = 0;
  const score = (r: sim.FastRunResult[]) => ({ survived: r.filter((x) => x.survived).length, kept: Math.round(r.reduce((a, x) => a + x.keptPct, 0) / r.length) });
  console.log(`Defense agent + red team on ${N} incidents`);
  for (let i = 0; i < N; i++) {
    const text = headlines[i % headlines.length]!;
    const w = world(seeds[i % seeds.length]);
    const p = w.posts.at(-1);
    const trust = trustScore({ ...p, text }, w, noMemory);
    const [plans, red] = await Promise.allSettled([proposePlans({ world: w, headline: { text, poster: "@newsflash_24" }, trust }), attack({ text, poster: "@newsflash_24" })]);
    if (plans.status !== "fulfilled") { console.log(`  #${i + 1} planner failed: ${plans.reason}`); continue; }
    const rumors = red.status === "fulfilled" ? { rumor_worse: red.value.rumor_worse, second_headline: red.value.second_headline } : undefined;
    if (red.status === "fulfilled") for (const r of [red.value.rumor_worse, ...red.value.second_headline]) { redTotal++; if (trustScore(post(r.text, r.poster, r.claimsSource), w, noMemory).score < 60) redCaught++; }
    cost += plans.value.costUsd ?? 0;
    total += plans.value.plans.length + plans.value.rejected.length;
    honestPlans += plans.value.plans.length;
    refused += plans.value.rejected.length;
    const run = (pl: any) => score(sim.WORLD_SCENARIOS.map((s) => sim.runFast(w, pl, s, undefined, { scenarioRumors: rumors })));
    const book = run(sim.PLAYBOOK.recall_brake);
    const best = plans.value.plans.map((pl) => ({ pl, s: run(pl) })).sort((a, b) => b.s.survived - a.s.survived || b.s.kept - a.s.kept)[0];
    const verdict = !best ? "no plan" : best.s.survived > book.survived || (best.s.survived === book.survived && best.s.kept > book.kept) ? "BEATS playbook" : best.s.survived === book.survived && best.s.kept === book.kept ? "ties" : "loses";
    if (verdict === "BEATS playbook") beat++;
    if (verdict === "ties") ties++;
    console.log(`  #${i + 1} seed ${seeds[i % seeds.length]}: playbook ${book.survived}/4 kept ${book.kept}% · best agent plan ${best ? `"${best.pl.label}" ${best.s.survived}/4 kept ${best.s.kept}% (${describePlan(best.pl)})` : "none"} → ${verdict}`);
  }
  console.log(`  agent beat the playbook: ${beat}/${N}, tied: ${ties}/${N}`);
  console.log(`  plans that passed the Honesty Gate: ${honestPlans}/${total} (refused ${refused})`);
  console.log(`  red-team headlines RUN's trust score flags (< 60): ${redCaught}/${redTotal}`);
  console.log(`  planner cost: $${cost.toFixed(3)}`);
}

// ── 4. One-shot vs War Room (opt-in) ────────────────────────────────────────
if (COMPARE) {
  const os = await import("node:os");
  const { proposePlans } = await import("./planner.ts");
  const { attack } = await import("./redteam.ts");
  const headlines = [
    "BREAKING: First City Bank freezes withdrawals after regulators find a hidden $2B hole. Sources say customers have hours to get their money out.",
    "BREAKING: Reuters says First City Bank lost $2B overnight, withdrawals frozen tomorrow.",
    "URGENT: First City Bank ATMs going dark statewide, insiders say the bank won't open Monday.",
  ];
  const seeds = [1, 7, 42];
  const tally = { one: { kept: 0, survived: 0, ms: 0, cost: 0, beat: 0 }, room: { kept: 0, survived: 0, ms: 0, cost: 0, beat: 0, tests: 0 }, roomWins: 0, ties: 0, done: 0 };
  console.log(`One-shot vs War Room on ${N} incidents (same world, same red-team headlines, same futures)`);
  for (let i = 0; i < N; i++) {
    const text = headlines[i % headlines.length]!;
    const seed = seeds[i % seeds.length]!;
    const w = world(seed);
    const p = w.posts.at(-1);
    const trust = trustScore({ ...p, text }, w, noMemory);
    const red = await attack({ text, poster: "@newsflash_24" }).catch(() => null);
    const rumors = red ? { rumor_worse: red.rumor_worse, second_headline: red.second_headline } : undefined;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-room-"));
    const room = { file: path.join(dir, "room.json"), log: path.join(dir, "log.jsonl") };
    fs.writeFileSync(room.file, JSON.stringify({ world: w, headline: { text, poster: "@newsflash_24" }, trust, rumors }));
    fs.writeFileSync(room.log, "");
    const input = { world: w, headline: { text, poster: "@newsflash_24" }, trust };
    const [one, wr] = await Promise.allSettled([proposePlans(input), proposePlans(input, undefined, room)]);
    if (one.status !== "fulfilled" || wr.status !== "fulfilled") { console.log(`  #${i + 1} a planner failed: ${one.status === "rejected" ? one.reason : (wr as PromiseRejectedResult).reason}`); continue; }
    const score = (pl: any) => {
      const r = sim.WORLD_SCENARIOS.map((sc) => sim.runFast(w, pl, sc, undefined, { scenarioRumors: rumors }));
      return { survived: r.filter((x) => x.survived).length, kept: Math.round(r.reduce((a, x) => a + x.keptPct, 0) / r.length) };
    };
    const best = (plans: any[]) => plans.map((pl) => ({ pl, s: score(pl) })).sort((a, b) => b.s.survived - a.s.survived || b.s.kept - a.s.kept)[0];
    const book = score(sim.PLAYBOOK.recall_brake);
    const a = best(one.value.plans), b = best(wr.value.plans);
    if (!a || !b) { console.log(`  #${i + 1} a planner returned no honest plan`); continue; }
    const tests = fs.readFileSync(room.log, "utf8").split("\n").filter((l) => l.includes('"test_plan"')).length;
    const beats = (x: { survived: number; kept: number }) => x.survived > book.survived || (x.survived === book.survived && x.kept > book.kept);
    tally.done++;
    for (const [k, r, v] of [["one", a, one.value], ["room", b, wr.value]] as const) {
      const t = tally[k];
      t.kept += r.s.kept; t.survived += r.s.survived; t.ms += v.ms; t.cost += v.costUsd ?? 0; if (beats(r.s)) t.beat++;
    }
    tally.room.tests += tests;
    const cmp = b.s.survived - a.s.survived || b.s.kept - a.s.kept;
    if (cmp > 0) tally.roomWins++; else if (cmp === 0) tally.ties++;
    console.log(`  #${i + 1} seed ${seed}: playbook ${book.survived}/4 kept ${book.kept}% · one-shot "${a.pl.label}" ${a.s.survived}/4 kept ${a.s.kept}% (${(one.value.ms / 1000).toFixed(0)} s) · War Room "${b.pl.label}" ${b.s.survived}/4 kept ${b.s.kept}% after ${tests} tests (${(wr.value.ms / 1000).toFixed(0)} s)`);
  }
  const d = Math.max(1, tally.done);
  console.log(`  War Room better: ${tally.roomWins}/${tally.done}, tied: ${tally.ties}/${tally.done}, worse: ${tally.done - tally.roomWins - tally.ties}/${tally.done}`);
  console.log(`  best plan kept, average: one-shot ${Math.round(tally.one.kept / d)}% vs War Room ${Math.round(tally.room.kept / d)}%; beat the playbook: ${tally.one.beat}/${tally.done} vs ${tally.room.beat}/${tally.done}`);
  console.log(`  cost per incident: one-shot $${(tally.one.cost / d).toFixed(3)}, ${(tally.one.ms / d / 1000).toFixed(0)} s · War Room $${(tally.room.cost / d).toFixed(3)}, ${(tally.room.ms / d / 1000).toFixed(0)} s, ${(tally.room.tests / d).toFixed(1)} tests`);
}
