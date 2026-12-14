// The War Room: an MCP server (stdio, JSON-RPC 2.0, one message per line) that gives the defense agent tools to do the
// work itself instead of guessing in one shot. Claude Code starts it for the planner's call (agent/planner.ts):
//
//   get_situation    what RUN's brain found and the bank's books (the same text the one-shot planner gets)
//   test_plan        run a draft plan through the real sim in all four futures, against the red team's headlines when
//                    they are in, next to the playbook's numbers. A draft the Honesty Gate refuses comes back refused.
//   check_statement  run one public statement through the Honesty Gate, with the gate's suggested rewrite
//
// The agent drafts, tests, reads the numbers, revises and submits. Nothing here touches the live bank: the plans it
// submits are still vetted by code and run as the real (Archil) futures, and the code picks the winner.
//
// env: WAR_ROOM_FILE  JSON written by the server: {world, headline, trust, trace, spike, rumors?}. Re-read on every
//                     call, so the red team's headlines count from the moment they arrive.
//      WAR_ROOM_LOG   JSONL the server tails: one line per tool call, shown on screen as the agent's work.
import fs from "node:fs";

// Anything a module prints must not reach stdout (that's the protocol channel).
console.log = (...a: unknown[]) => process.stderr.write(a.map(String).join(" ") + "\n");
console.info = console.log;

const sim = await import("../sim/index.ts");
const { vet, situation } = await import("./planner.ts");
const { honestyGate } = await import("./index.ts");

const FILE = process.env.WAR_ROOM_FILE ?? "";
const LOG = process.env.WAR_ROOM_LOG ?? "";

const ACTION = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["brake", "recall", "message", "raise_rate", "borrow_fed", "sell_assets"] },
    on: { type: "boolean" }, maxPerTick: { type: "number" }, message: { type: "string" }, text: { type: "string" },
    deltaRate: { type: "number" }, amount: { type: "number" },
  },
  required: ["kind"],
};

export const TOOLS = [
  { name: "get_situation", description: "What RUN found (headline, trust score, spike, Patient Zero) and the bank's books, plus your memory of past incidents.", inputSchema: { type: "object", properties: {} } },
  {
    name: "test_plan",
    description: "Run a draft defense through the bank's simulator in all four futures (rumor_fades, rumor_worse, second_headline, fed_slow), against the red team's follow-up headlines when they are ready. Returns per-world survived/kept and the playbook's numbers to beat. Statements the Honesty Gate refuses come back refused.",
    inputSchema: {
      type: "object",
      properties: { label: { type: "string" }, recallFollowups: { type: "boolean" }, actions: { type: "array", items: ACTION } },
      required: ["label", "actions"],
    },
  },
  {
    name: "check_statement",
    description: "Check one public statement against the bank's Honesty Gate before you use it. Returns whether it would be blocked, why, and an honest rewrite.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
];

interface Room { world: any; headline: { text: string; poster: string }; trust: any; trace?: any; spike?: any; rumors?: any; investigation?: any }
const room = (): Room => JSON.parse(fs.readFileSync(FILE, "utf8"));
const log = (entry: Record<string, unknown>) => { if (LOG) try { fs.appendFileSync(LOG, JSON.stringify({ at: Date.now(), ...entry }) + "\n"); } catch { /* the log is for the screen only */ } };

/** Every world's result for one plan, and the totals the winner is picked by. Exported for tests. */
export function testPlan(r: Room, plan: any) {
  const runs = sim.WORLD_SCENARIOS.map((s) => sim.runFast(r.world, plan, s, undefined, { scenarioRumors: r.rumors ?? undefined }));
  return {
    survived: runs.filter((x) => x.survived).length,
    worlds: runs.length,
    keptPct: Math.round(runs.reduce((a, x) => a + x.keptPct, 0) / runs.length),
    perWorld: runs.map((x) => ({ world: x.scenario, survived: x.survived, keptPct: x.keptPct, cashPct: x.finalCashPct, extraInterest: x.extraInterest })),
  };
}

export async function callTool(name: string, args: any): Promise<unknown> {
  const r = room();
  switch (name) {
    case "get_situation": {
      log({ tool: name, redTeamIn: !!r.rumors, investigatorIn: !!r.investigation });
      return { situation: situation(r), redTeamHeadlinesIn: !!r.rumors, investigatorReported: !!r.investigation };
    }
    case "check_statement": {
      const g = honestyGate(r.world, String(args?.text ?? ""), r.trust);
      log({ tool: name, blocked: g.blocked });
      return g.blocked ? { blocked: true, rule: g.rule, reason: g.reason, honestRewrite: g.rewrite } : { blocked: false };
    }
    case "test_plan": {
      const { plans, rejected } = vet({ plans: [args] }, r.world, r.trust);
      if (!plans.length) {
        const why = rejected[0];
        log({ tool: name, label: String(args?.label ?? "").slice(0, 16), refused: why?.reason ?? "no valid actions" });
        return why ? { refused: true, statement: why.text, reason: why.reason, honestRewrite: why.rewrite } : { refused: true, reason: "no valid actions in the plan" };
      }
      const plan = plans[0]!;
      const mine = testPlan(r, plan);
      const book = testPlan(r, sim.PLAYBOOK.recall_brake);
      const beats = mine.survived > book.survived || (mine.survived === book.survived && mine.keptPct > book.keptPct);
      log({ tool: name, label: plan.label, survived: mine.survived, worlds: mine.worlds, keptPct: mine.keptPct, beatsPlaybook: beats });
      return {
        plan: plan.label, asTested: plan.actions, ...mine,
        playbook: { label: "Recall + Brake", survived: book.survived, keptPct: book.keptPct },
        beatsPlaybook: beats,
        against: r.rumors ? "the red team's headlines" : "the canned follow-up headlines (the red team is still writing)",
      };
    }
    default: throw new Error(`no such tool: ${name}`);
  }
}

const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");

async function handle(m: any) {
  if (m?.id === undefined) return;
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id: m.id, result });
  switch (m.method) {
    case "initialize":
      return reply({ protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "war-room", version: "1.0.0" } });
    case "ping": return reply({});
    case "tools/list": return reply({ tools: TOOLS });
    case "tools/call":
      try {
        return reply({ content: [{ type: "text", text: JSON.stringify(await callTool(String(m.params?.name), m.params?.arguments ?? {})) }] });
      } catch (e) {
        return reply({ content: [{ type: "text", text: `error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });
      }
    default: return send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } });
  }
}

// Run as a server only when started directly (tests import callTool/testPlan).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg: unknown;
      try { msg = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); continue; }
      void handle(msg);
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
