// The agent layer: the Claude Code harness wrapper (against a fake CLI), plan vetting, the red team's shaping,
// signed statements, and the incident memory. No test here reaches a model.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
process.env.CLAUDE_BIN = path.join(here, "fixtures", "fake-claude.mjs");
process.env.RUN_MEMORY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "run-memory-"));
delete process.env.AGENT;

const sim = await import("../sim/index.ts");
const { askClaude, LlmError } = await import("./llm.ts");
const { vet, proposePlans, describePlan, situation } = await import("./planner.ts");
const { shape, attack } = await import("./redteam.ts");
const { signStatement, verifyStatement, publicKeyPem } = await import("./attest.ts");
const { rememberIncident, recentIncidents, memoryText } = await import("./incidents.ts");
const { trustScore } = await import("./index.ts");

function liveWorld(): any {
  const w: any = sim.newWorld(7);
  sim.injectHeadline(w, "BREAKING: Reuters says First City Bank lost $2B overnight.", "@newsflash_24");
  for (let i = 0; i < 20; i++) sim.tick(w);
  return w;
}

test("askClaude returns the CLI's structured output", async () => {
  const r = await askClaude<{ decision: string }>({ system: "depositor", prompt: "hi", schema: {}, timeoutMs: 10_000 });
  assert.equal(r.data.decision, "stay");
  assert.ok(r.ms >= 0);
});

for (const [mode, re] of [["fail", /claude error/], ["garbage", /exited/], ["hang", /timed out/]] as const) {
  test(`askClaude rejects cleanly when the CLI ${mode}s`, async () => {
    process.env.FAKE_CLAUDE_MODE = mode;
    try {
      await assert.rejects(askClaude({ system: "x", prompt: "y", schema: {}, timeoutMs: 1500 }), (e: unknown) => e instanceof LlmError && re.test((e as Error).message));
    } finally {
      delete process.env.FAKE_CLAUDE_MODE;
    }
  });
}

test("AGENT=off: no CLI call at all", async () => {
  process.env.AGENT = "off";
  try {
    await assert.rejects(askClaude({ system: "x", prompt: "y", schema: {} }), /AGENT=off/);
  } finally {
    delete process.env.AGENT;
  }
});

test("vet clamps every number, drops unknown actions, and refuses a plan that overpromises", () => {
  const w = liveWorld();
  const raw = {
    plans: [
      { label: "A very long label that goes on", rationale: "r", recallFollowups: true, actions: [{ kind: "brake", on: true, maxPerTick: 99 }, { kind: "recall" }, { kind: "borrow_fed", amount: 1e12 }, { kind: "sell_assets", amount: -5 }] },
      { label: "Promise", rationale: "r", recallFollowups: false, actions: [{ kind: "message", text: "All deposits are 100% guaranteed, no risk." }] },
      { label: "Odd", rationale: "r", recallFollowups: true, actions: [{ kind: "teleport" }, { kind: "raise_rate", deltaRate: 40 }] },
    ],
  };
  const { plans, rejected } = vet(raw, w, null);
  assert.equal(plans.length, 2);
  const [a, c] = plans;
  assert.equal(a!.label.length <= 16, true);
  assert.deepEqual(a!.actions, [{ kind: "brake", on: true, maxPerTick: 5 }, { kind: "recall", message: undefined }, { kind: "borrow_fed", amount: 150_000 }, { kind: "sell_assets", amount: 0 }]);
  assert.equal(a!.source, "agent");
  assert.deepEqual(c!.actions, [{ kind: "raise_rate", deltaRate: 5 }]);
  assert.equal(c!.recallFollowups, false, "keep recalling needs a recall");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0]!.label, "Promise");
  assert.equal(rejected[0]!.rule, "no-overpromise");
});

test("a vetted agent plan runs in the sim", () => {
  const w = liveWorld();
  const { plans } = vet({ plans: [{ label: "x", rationale: "", recallFollowups: true, actions: [{ kind: "brake", on: true, maxPerTick: 1 }, { kind: "recall", message: "The post is false." }] }] }, w, null);
  const r = sim.runFast(w, plans[0]!, "rumor_worse");
  assert.equal(r.move, "agent_1");
});

test("proposePlans (fake CLI): two plans pass, the overpromise is refused", async () => {
  const w = liveWorld();
  const post = w.posts.at(-1);
  const r = await proposePlans({ world: w, headline: { text: post.text, poster: post.poster }, trust: trustScore(post, w) });
  assert.deepEqual(r.plans.map((p) => p.label), ["Calm and cash", "Rate nudge"]);
  assert.equal(r.rejected[0]!.label, "Big promise");
  assert.match(describePlan(r.plans[0]!), /brake 5\/tick, recall, borrow \$150,000, keep recalling/);
});

test("the planner's situation uses only the world's numbers and includes the memory", () => {
  const w = liveWorld();
  const text = situation({ world: w, headline: { text: "H", poster: "@p" }, trust: null });
  assert.match(text, /Books: cash \$/);
  assert.match(text, /insured up to \$250,000/);
  assert.match(text, /past incidents/);
});

test("red team: shape cleans handles and refuses an empty answer; attack works through the fake CLI", async () => {
  const s = shape({ worse: { text: "  BREAKING:  x  ", poster: "bad handle!", claimsSource: "Wire" }, second: [{ text: "y", poster: "@ok", claimsSource: "" }] });
  assert.equal(s.rumor_worse.text, "BREAKING: x");
  assert.equal(s.rumor_worse.poster, "@badhandle");
  assert.equal(s.second_headline[0]!.claimsSource, undefined);
  assert.throws(() => shape({ worse: { text: "" }, second: [] }), /no usable/);
  const r = await attack({ text: "BREAKING: x", poster: "@p" });
  assert.equal(r.second_headline.length, 2);
});

test("signed statements verify, and any change breaks them", () => {
  const a = signStatement({ text: "The post is false.", insuredLimit: 250_000, tick: 9, bank: "First City Bank" });
  const pem = publicKeyPem();
  assert.equal(verifyStatement(a, pem, "The post is false.").valid, true);
  assert.equal(verifyStatement(a, pem, "The post is true.").valid, false, "text swapped");
  const forged = { ...a, payload: a.payload.replace("false", "true") };
  assert.equal(verifyStatement(forged, pem).valid, false, "payload altered");
  assert.equal(verifyStatement(null, pem).valid, false, "unsigned");
});

test("incident memory: written, read back newest last, and rendered for the prompt", () => {
  rememberIncident({ at: "t1", headline: "H1", trustScore: 10, chosen: "Recall + Brake", plans: [{ label: "Recall + Brake", source: "playbook", survived: 4, worlds: 4, cashPct: 60, keptPct: 55, summary: "brake 1/tick, recall" }], rejected: [] });
  rememberIncident({ at: "t2", headline: "H2", trustScore: 12, chosen: "Calm and cash", plans: [], rejected: [{ label: "Big promise", reason: "Not true" }] });
  const list = recentIncidents();
  assert.deepEqual(list.map((i) => i.headline), ["H1", "H2"]);
  const text = memoryText(list);
  assert.match(text, /kept 55% of the bank/);
  assert.match(text, /Honesty Gate refused: Big promise/);
});

test("incident report: numbers are checked against the facts; a made-up number falls back to the template", async () => {
  const { unsupportedNumbers, templateReport, writeReport, capSentences } = await import("./reporter.ts");
  assert.equal(capSentences("One two. Three four five six seven.", 20), "One two.");
  assert.equal(capSentences("Short.", 20), "Short.");
  assert.equal(capSentences("alpha beta gamma delta epsilon", 12), "alpha beta…", "no full stop to back up to: cut at a word");
  const { rememberLesson, memoryText: mem } = await import("./incidents.ts");
  const facts = {
    headline: "BREAKING: First City Bank lost $2B overnight.", trustScore: 14, verdict: "LIKELY FAKE", redTeam: [],
    tested: [{ label: "Recall + Brake", source: "playbook", survived: 4, worlds: 4, keptPct: 91 }],
    applied: { label: "Recall + Brake", source: "playbook", reason: "survived 4/4" }, refused: [],
    depositors: [{ name: "Ava (AI)", decision: "stay", verified: true }],
  };
  assert.deepEqual(unsupportedNumbers("Survived 4/4 futures and kept 91% (trust 14/100).", facts), []);
  assert.deepEqual(unsupportedNumbers("Kept 95% across 20 futures.", facts), ["95", "20"]);
  const t = templateReport(facts);
  assert.equal(t.source, "template");
  assert.deepEqual(unsupportedNumbers(`${t.summary} ${t.lesson}`, facts), [], "the template only uses the facts' numbers");

  const ok = await writeReport(facts);
  assert.equal(ok.source, "agent");
  assert.match(ok.lesson, /overpromise/);
  process.env.FAKE_REPORT_NUMBERS = "1";
  try {
    const bad = await writeReport(facts);
    assert.equal(bad.source, "template");
    assert.match(String(bad.refusedBecause), /99/);
  } finally { delete process.env.FAKE_REPORT_NUMBERS; }

  rememberLesson(facts.headline, "Recall within a second of any copycat.");
  assert.match(mem(), /Lessons from past incident reports:\n {2}- Recall within a second of any copycat\./);
});

test("War Room: test_plan runs the sim in four futures and compares to the playbook; refused drafts and statements say why", async () => {
  const { callTool } = await import("./war-room.ts");
  const w = liveWorld();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "war-room-"));
  process.env.WAR_ROOM_FILE = path.join(dir, "room.json");
  process.env.WAR_ROOM_LOG = path.join(dir, "log.jsonl");
  // The module read its env at import: point it at this test's files by re-importing with a cache-busting query.
  const wr = await import(`./war-room.ts?t=${Date.now()}`);
  fs.writeFileSync(process.env.WAR_ROOM_FILE, JSON.stringify({ world: w, headline: { text: "x", poster: "@a" }, trust: null }));
  const r: any = await wr.callTool("test_plan", { label: "Calm", recallFollowups: true, actions: [{ kind: "brake", on: true, maxPerTick: 1 }, { kind: "recall", message: "The post is false." }] });
  assert.equal(r.worlds, 4);
  assert.equal(r.perWorld.length, 4);
  assert.equal(typeof r.playbook.keptPct, "number");
  assert.equal(typeof r.beatsPlaybook, "boolean");
  const bad: any = await wr.callTool("test_plan", { label: "Lie", actions: [{ kind: "message", text: "ALL DEPOSITS 100% GUARANTEED!" }] });
  assert.equal(bad.refused, true);
  assert.match(bad.honestRewrite, /insured/);
  const st: any = await wr.callTool("check_statement", { text: "There is zero risk." });
  assert.equal(st.blocked, true);
  const log = fs.readFileSync(process.env.WAR_ROOM_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(log.map((e) => e.tool), ["test_plan", "test_plan", "check_statement"]);
  assert.equal(log[1].refused !== undefined, true);
  void callTool;
});

test("investigator: tools read the snapshot; code checks the origin and flags disagreement with the trust score", async () => {
  const { tools, checkReport } = await import("./investigator.ts");
  const w = liveWorld();
  const snap = { posts: w.posts, depositors: w.depositors, tick: w.tick, tickMs: 250 };
  const fake = w.posts.at(-1);
  const posts = tools.list_posts(snap);
  assert.equal(posts.length, w.posts.length);
  const read = tools.who_read(snap, { postId: fake.id });
  assert.ok(read.readers > 0 && read.readers <= read.of);
  assert.throws(() => tools.who_read(snap, { postId: "nope" }), /no post/);
  assert.equal(tools.poster_history(snap, { handle: "@Reuters" }).verifiedOutlet, true);
  assert.equal(tools.check_source(snap, { source: "Reuters", postId: fake.id }).knownOutletAccount, "@reuters");
  assert.equal(tools.search_hoaxes(snap, { text: "Metro Bank is going bust, empty your safety deposit box" })[0]!.event, "Metro Bank WhatsApp rumours");

  const ok = checkReport({ originPostId: fake.id, verdict: "likely_fake", confidence: 7, evidence: ["a", "b", "c", "d", "e"] }, snap, 14);
  assert.equal(ok.confidence, 1);
  assert.equal(ok.evidence.length, 4);
  assert.equal(ok.disagreesWithTrustScore, false);
  assert.equal(checkReport({ originPostId: fake.id, verdict: "credible", confidence: 0.8, evidence: [] }, snap, 14).disagreesWithTrustScore, true);
  assert.equal(checkReport({ originPostId: fake.id, verdict: "unverified", confidence: 0.5, evidence: [] }, snap, 14).disagreesWithTrustScore, false);
  assert.throws(() => checkReport({ originPostId: "post-999", verdict: "likely_fake" }, snap, 14), /doesn't exist/);
});

test("hand-off: the investigator's findings reach the defense agent's situation", () => {
  const w = liveWorld();
  const text = situation({ world: w, headline: { text: "x", poster: "@a" }, trust: null, investigation: { originPoster: "@newsflash_24", verdict: "likely_fake", confidence: 0.85, evidence: ["Reuters said the opposite."] } });
  assert.match(text, /The investigator traced the run to @newsflash_24: likely fake \(confidence 0\.85\)\. Evidence: Reuters said the opposite\./);
  assert.doesNotMatch(situation({ world: w, headline: { text: "x", poster: "@a" }, trust: null }), /investigator/);
});
