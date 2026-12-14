// The agent loop end to end, against a fake `claude` CLI (agent/fixtures/fake-claude.mjs) and the real sim, with the
// server's stand-in engine: red team → defense agent → vetted plans become futures columns → the Honesty Gate shows the
// agent's refused statement → the defense is signed → the depositor agents get their turns.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startRunBrainServer } from "./harness.ts";
import { Operator, Screen } from "./ws-client.ts";

const FAKE_CLAUDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../agent/fixtures/fake-claude.mjs");
const AGENTS_ON = { AGENT: "on", CLAUDE_BIN: FAKE_CLAUDE, AGENT_WAIT_MS: "4000", DEPOSITOR_DELAY_MS: "100", REPORT_DELAY_MS: "100" };

async function incident(t: test.TestContext, env: Record<string, string>) {
  const server = await startRunBrainServer({ delaysMs: [150, 250, 350], env });
  t.after(() => server.stop());
  const screen = await new Screen(server.wsBase).connect();
  const op = await new Operator(server.wsBase).connect();
  t.after(() => Promise.all([screen.close(), op.close()]));
  await screen.waitForState(() => true);
  op.op({ t: "shock", text: "BREAKING: Reuters says First City Bank lost $2B overnight." });
  return { screen, op };
}

test("agents on: plans and red-team headlines reach the futures, the refused plan is the BLOCKED claim, the defense is signed", async (t) => {
  const { screen, op } = await incident(t, AGENTS_ON);

  const red = await screen.waitForEvent("redteam", 8000);
  assert.equal((red.data.rumors as unknown[]).length, 3);
  const plans = await screen.waitForEvent("agent_plans", 8000);
  assert.deepEqual((plans.data.plans as { label: string }[]).map((p) => p.label), ["Calm and cash", "Rate nudge"]);
  assert.equal((plans.data.rejected as { label: string }[])[0]!.label, "Big promise");
  // The defense agent worked in the War Room: its tool calls reached the screen as they happened, and the plan it
  // submitted cites the test it ran (the fake CLI really drives the War Room over MCP).
  assert.equal(plans.data.mode, "war-room");
  const work = screen.events("agent_work").filter((e) => e.data.agent === "planner");
  assert.deepEqual(work.map((e) => e.data.tool), ["get_situation", "test_plan", "check_statement"]);
  assert.equal(work[1]!.data.worlds, 4);
  assert.equal(plans.data.tests, 1);
  assert.match(String((plans.data.plans as { rationale: string }[])[0]!.rationale), /^Tested: \d\/4, kept \d+%\.$/);

  // The three LLM depositors are on the street, and they take a turn after the headline.
  const world = await screen.waitForState((w) => w.depositors.some((d) => d.id === "ai-zoe"));
  assert.equal(world.depositors.filter((d) => d.id.startsWith("ai-")).length, 3);
  await screen.waitForEvent("depositor_agent", 8000);

  op.op({ t: "run_futures" });
  const start = await screen.waitForEvent("futures_start", 8000);
  const cols = (start.data.cells as { move: string; source?: string }[]).slice(0, 5);
  assert.deepEqual(cols.map((c) => c.move), ["Do nothing", "Recall + Brake", "Calm and cash", "Rate nudge", "Brake"]);
  assert.deepEqual(cols.map((c) => c.source), ["playbook", "playbook", "agent", "agent", "playbook"]);
  const done = await screen.waitForEvent("futures_complete", 8000);
  // The stand-in engine simulated nothing, so it can never crown an agent plan.
  assert.equal(done.data.winnerId, "recall_brake");

  op.op({ t: "trigger_blocked" });
  const blocked = await screen.waitForEvent("blocked", 8000);
  assert.match(String(blocked.data.claim), /100% GUARANTEED/);
  assert.match(String(blocked.data.source), /defense agent plan "Big promise"/);

  op.op({ t: "apply_defense" });
  const att = await screen.waitForEvent("attestation", 8000);
  assert.match(String(att.data.keyId), /^[0-9a-f]{16}$/);
  const signed = await screen.waitForState((w) => !!(w as { attestation?: unknown }).attestation);
  assert.ok(signed);
  // No measured winner → the playbook default ran, so no "defense" event claims an agent plan was applied.
  assert.equal(screen.events("defense").length, 0);

  // The investigator dug into the feed with its tools and named a real post as the origin.
  const inv = await screen.waitForEvent("investigation", 8000);
  assert.match(String(inv.data.originPostId), /^post-/);
  assert.equal(inv.data.verdict, "likely_fake");
  assert.equal(inv.data.confidence, 1, "the fake's confidence of 3 was clamped");
  assert.ok(screen.events("agent_work").some((e) => e.data.agent === "investigator" && e.data.tool === "who_read"));

  // The incident report: written by the agent, fact-checked, shown.
  const report = await screen.waitForEvent("incident_report", 8000);
  assert.equal(report.data.source, "agent");
  assert.match(String(report.data.lesson), /overpromise/);
});

test("agents off: no agent calls, the five playbook moves, the classic false claim", async (t) => {
  const { screen, op } = await incident(t, { AGENT: "off" });
  await screen.waitForEvent("trust", 8000);
  op.op({ t: "run_futures" });
  const start = await screen.waitForEvent("futures_start", 8000);
  assert.deepEqual((start.data.cells as { move: string }[]).slice(0, 5).map((c) => c.move), ["Do nothing", "Raise rate", "Brake", "Recall + Brake", "Lie"]);
  op.op({ t: "trigger_blocked" });
  const blocked = await screen.waitForEvent("blocked", 8000);
  assert.equal(blocked.data.claim, "ALL DEPOSITS 100% GUARANTEED!");
  assert.equal(screen.events("agent_plans").length + screen.events("redteam").length + screen.events("depositor_agent").length, 0);
  const world = await screen.waitForState(() => true);
  assert.equal(world.depositors.some((d) => d.id.startsWith("ai-")), false);
});

test("a failing CLI falls back to the playbook and says so", async (t) => {
  const { screen, op } = await incident(t, { ...AGENTS_ON, FAKE_CLAUDE_MODE: "fail" });
  const failed = await screen.waitForEvent("agent_status", 8000).then(async () => {
    for (let i = 0; i < 40 && !screen.events("agent_status").some((e) => e.data.agent === "planner" && e.data.status === "failed"); i++) await new Promise((r) => setTimeout(r, 100));
    return screen.events("agent_status").find((e) => e.data.agent === "planner" && e.data.status === "failed");
  });
  assert.ok(failed, "planner reported failed");
  op.op({ t: "run_futures" });
  const start = await screen.waitForEvent("futures_start", 8000);
  assert.deepEqual((start.data.cells as { move: string }[]).slice(0, 5).map((c) => c.move), ["Do nothing", "Raise rate", "Brake", "Recall + Brake", "Lie"]);
  await screen.waitForEvent("futures_complete", 8000);

  // The reporter fails too: the code's own template report is shown instead, built only from the facts.
  op.op({ t: "apply_defense" });
  const report = await screen.waitForEvent("incident_report", 8000);
  assert.equal(report.data.source, "template");
  assert.match(String(report.data.summary), /trust score \d+\/100/);
  assert.match(String(report.data.summary), /no per-plan results/, "the stand-in engine measured nothing, and the report says so");
});

test("COPYCATS=on: the red team's headlines land on the live feed, get recalled after the defense, and replay with RUN off", async (t) => {
  const { screen, op } = await incident(t, { ...AGENTS_ON, COPYCATS: "on", COPYCAT_DELAYS_MS: "300,1500", DEPOSITOR_AGENTS: "off" });
  const isCopy = (e: { data: Record<string, unknown> }) => e.data.copycat === true;
  const waitCopies = async (n: number, ms = 8000) => {
    const end = Date.now() + ms;
    while (screen.events("post").filter(isCopy).length < n) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${n} copycats`);
      await new Promise((r) => setTimeout(r, 50));
    }
    return screen.events("post").filter(isCopy);
  };

  const first = (await waitCopies(1))[0]!;
  const red = screen.events("redteam")[0]!;
  const texts = (red.data.rumors as { scenario: string; text: string }[]).filter((r) => r.scenario === "second_headline").map((r) => r.text);
  assert.equal(first.data.text, texts[0], "the first copycat is the red team's first follow-up");
  assert.equal(screen.events("redteam").length, 1, "a copycat does not start a new incident");

  // Defense applied (playbook default keeps recalling): the next copycat is recalled half a second after it lands.
  op.op({ t: "apply_defense" });
  await screen.waitForEvent("attestation", 8000);
  const second = (await waitCopies(2))[1]!;
  const end = Date.now() + 3000;
  while (!screen.events("recall").some(isCopy) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  const recall = screen.events("recall").find(isCopy)!;
  assert.ok(recall, "the copycat was recalled");
  assert.equal(recall.data.postId, second.data.id);

  // RUN off replay: the same attack lands again at the same times, and nobody recalls it. (The test clock runs 25x
  // fast, so the bank fails before the second copycat is due, and a failed bank gets no more copycats.)
  const recallsBefore = screen.events("recall").filter(isCopy).length;
  op.op({ t: "rewind", safetyOn: false });
  const replay = (await waitCopies(3)).slice(2);
  assert.equal(replay[0]!.data.text, texts[0]);
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(screen.events("recall").filter(isCopy).length, recallsBefore);
});

test("copycats are off by default", async (t) => {
  const { screen } = await incident(t, { ...AGENTS_ON, COPYCAT_DELAYS_MS: "100,200", DEPOSITOR_AGENTS: "off" });
  await screen.waitForEvent("redteam", 8000);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(screen.events("post").filter((e) => e.data.copycat === true).length, 0);
});

test("COMMANDER=on: the commander runs the beats itself, in order; the code refuses an early defense", async (t) => {
  const { screen } = await incident(t, { ...AGENTS_ON, COMMANDER: "on", COMMANDER_DELAY_MS: "50", DEPOSITOR_AGENTS: "off", REPORT_DELAY_MS: "60000", TICK_MS: "250" });
  // No operator clicks below: the (fake) commander drives the whole response over its MCP tools.
  const done = await screen.waitForEvent("archil_diff", 20_000).then(() => true, () => false);
  const end = Date.now() + 10_000;
  while (!screen.events("commander").some((e) => e.data.status === "done") && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  const cmd = screen.events("commander");
  const summary = String(cmd.find((e) => e.data.status === "done")?.data.summary);
  assert.equal(summary, "Fake commander: refused,run_futures,trigger_blocked,apply_defense,show_diff.");
  const refused = cmd.find((e) => e.data.refused);
  assert.equal(refused?.data.action, "apply_defense");
  assert.match(String(refused?.data.refused), /run the futures first/);
  assert.ok(done, "the commander got all the way to the diff");
  assert.ok(screen.events("futures_complete").length === 1 && screen.events("attestation").length === 1);
  assert.ok(cmd.filter((e) => e.data.ok === true).every((e) => String(e.data.why).length > 0), "every beat carries its reason");
});

test("commander guardrails: only the four beats, once each, never with RUN off", async () => {
  const { refusal } = await import("../src/commander.ts");
  const { state } = await import("../src/state.ts");
  const s = { id: 1, world: state.world, done: new Set<any>(), seen: new Set<string>(), actions: 0, startedAt: 0 };
  state.world.safety = true;
  assert.match(String(refusal("rewind", s)), /not a commander beat/);
  assert.match(String(refusal("kill_sandbox", s)), /not a commander beat/);
  assert.match(String(refusal("apply_defense", s)), /futures first/);
  assert.equal(refusal("run_futures", s), null);
  s.done.add("run_futures");
  assert.match(String(refusal("run_futures", s)), /already ran/);
  s.seen.add("futures_complete");
  assert.equal(refusal("apply_defense", s), null);
  assert.match(String(refusal("show_diff", s)), /after the defense/);
  state.world.safety = false;
  assert.match(String(refusal("apply_defense", s)), /RUN is off/);
  assert.match(String(refusal("run_futures", null)), /no incident/);
});

test("an investigator that names a post that doesn't exist is refused", async (t) => {
  const { screen } = await incident(t, { ...AGENTS_ON, FAKE_BAD_ORIGIN: "1", DEPOSITOR_AGENTS: "off" });
  const end = Date.now() + 8000;
  while (!screen.events("agent_status").some((e) => e.data.agent === "investigator" && e.data.status === "failed") && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  const failed = screen.events("agent_status").find((e) => e.data.agent === "investigator" && e.data.status === "failed");
  assert.match(String(failed?.data.error), /doesn't exist/);
  assert.equal(screen.events("investigation").length, 0);
});
