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
const AGENTS_ON = { AGENT: "on", CLAUDE_BIN: FAKE_CLAUDE, AGENT_WAIT_MS: "4000", DEPOSITOR_DELAY_MS: "100" };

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
});
