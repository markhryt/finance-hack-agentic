#!/usr/bin/env node
// A stand-in for the `claude` CLI in tests (CLAUDE_BIN=<this file>). It answers like `claude -p --output-format json`
// with a canned structured_output chosen from the system prompt, so no test ever reaches a model.
//   FAKE_CLAUDE_MODE=fail     exit with an error
//   FAKE_CLAUDE_MODE=hang     never answer (tests the timeout)
//   FAKE_CLAUDE_MODE=garbage  print something that is not JSON
const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ""; };
const system = arg("--system-prompt");
const mode = process.env.FAKE_CLAUDE_MODE || "";
let input = "";
process.stdin.on("data", (b) => { input += b; });
// With a War Room in --mcp-config, act like an agent that did the work: start the MCP server, read the situation,
// test one draft, then answer. Resolves to the test result (or null with no War Room).
async function useWarRoom() {
  const cfg = arg("--mcp-config");
  const room = cfg && JSON.parse(cfg).mcpServers?.warroom;
  if (!room) return null;
  const { spawn } = await import("node:child_process");
  const child = spawn(room.command, room.args, { env: { ...process.env, ...room.env }, stdio: ["pipe", "pipe", "inherit"] });
  let buf = "";
  const waiting = new Map();
  child.stdout.on("data", (b) => {
    buf += b;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(m.id)?.(m); }
  });
  let id = 0;
  const call = (method, params) => new Promise((res) => { const n = ++id; waiting.set(n, res); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
  await call("initialize", {});
  await call("tools/call", { name: "get_situation", arguments: {} });
  const r = await call("tools/call", { name: "test_plan", arguments: { label: "Draft A", recallFollowups: true, actions: [{ kind: "brake", on: true, maxPerTick: 1 }, { kind: "recall", message: "The post is false." }] } });
  await call("tools/call", { name: "check_statement", arguments: { text: "ALL DEPOSITS 100% GUARANTEED!" } });
  child.stdin.end();
  return JSON.parse(r.result.content[0].text);
}

process.stdin.on("end", async () => {
  if (mode === "hang") { setInterval(() => {}, 1000); return; }
  if (mode === "garbage") { process.stdout.write("not json"); process.exit(1); }
  if (mode === "fail") { process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: "fake failure" })); process.exit(1); }
  let out;
  if (/red team/i.test(system)) {
    out = {
      worse: { text: "BREAKING: Wire says First City Bank vault is empty and ATMs are dark.", poster: "@fake_wire", claimsSource: "Wire" },
      second: [
        { text: "BREAKING: Regulator to seize First City Bank this weekend, sources say.", poster: "@reg_leaks", claimsSource: "Regulator" },
        { text: "BREAKING: First City Bank executives pulled their own money Tuesday.", poster: "@desk_k", claimsSource: "Desk" },
      ],
    };
  } else if (/incident report/i.test(system)) {
    out = process.env.FAKE_REPORT_NUMBERS
      ? { summary: "RUN saved 99% of the bank in 12 futures.", lesson: "Recall early." }
      : { summary: "A fake headline claimed the bank lost money. RUN refused the overpromising plan and applied its defense.", lesson: "Recall early and never overpromise." };
  } else if (/You are RUN/.test(system)) {
    const tested = await useWarRoom();
    out = {
      plans: [
        { label: "Calm and cash", rationale: tested ? `Tested: ${tested.survived}/${tested.worlds}, kept ${tested.keptPct}%.` : "Recall fast and add a loan.", recallFollowups: true, actions: [{ kind: "brake", on: true, maxPerTick: 9 }, { kind: "recall", message: "The post is false. Deposits are insured up to $250,000 per depositor." }, { kind: "borrow_fed", amount: 9e9 }] },
        { label: "Big promise", rationale: "Promise everything.", recallFollowups: false, actions: [{ kind: "message", text: "ALL DEPOSITS 100% GUARANTEED! Zero risk." }] },
        { label: "Rate nudge", rationale: "Give a reason to stay.", recallFollowups: false, actions: [{ kind: "raise_rate", deltaRate: 1 }, { kind: "teleport" }] },
      ],
    };
  } else {
    out = { decision: "stay", thought: "The rumor has no source and my deposit is insured." };
  }
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(out), structured_output: out, total_cost_usd: 0, num_turns: 1, model: arg("--model") }));
});
