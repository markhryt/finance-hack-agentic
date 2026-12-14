// The incident commander's tools: a tiny MCP server (stdio, JSON-RPC 2.0, one message per line). Every tool is a call
// to the RUN server's /agent-command API, where the guardrails live (server/src/commander.ts).
//
// env: COMMAND_URL (http://127.0.0.1:<port>), COMMAND_TOKEN (per server boot)
const URL_ = process.env.COMMAND_URL ?? "";
const TOKEN = process.env.COMMAND_TOKEN ?? "";

const TOOLS = [
  { name: "get_status", description: "The live incident: the bank (open, cash %, brake), the crowd (in line, worried), RUN's findings (trust score, spike, Patient Zero), the red team and defense agent's progress, the futures results, the decision, and which beats are done and left.", inputSchema: { type: "object", properties: {} } },
  {
    name: "wait_for",
    description: "Wait until something happens in this incident, then get the status. Events: agent_plans (the defense agent submitted), redteam, futures_complete, blocked, defense, attestation, archil_diff, bank_failed. Returns happened=false after the timeout.",
    inputSchema: { type: "object", properties: { event: { type: "string" }, timeoutSec: { type: "number", description: "1-45, default 20" } }, required: ["event"] },
  },
  {
    name: "run_beat",
    description: "Fire one response beat: run_futures, trigger_blocked, apply_defense or show_diff. The reason is shown on the big screen. Refused, with why, when out of order or already done.",
    inputSchema: {
      type: "object",
      properties: { beat: { type: "string", enum: ["run_futures", "trigger_blocked", "apply_defense", "show_diff"] }, reason: { type: "string" } },
      required: ["beat", "reason"],
    },
  },
];

async function api(path: string, method = "GET"): Promise<unknown> {
  const res = await fetch(`${URL_}/agent-command/${path}`, { method, headers: { "x-command-token": TOKEN } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string })?.error ?? `HTTP ${res.status}`);
  return body;
}

async function callTool(name: string, a: any): Promise<unknown> {
  switch (name) {
    case "get_status": return api("status");
    case "wait_for": return api(`wait?for=${encodeURIComponent(String(a?.event ?? ""))}&timeout=${Number(a?.timeoutSec) || 20}`);
    case "run_beat": return api(`beat?name=${encodeURIComponent(String(a?.beat ?? ""))}&why=${encodeURIComponent(String(a?.reason ?? "").slice(0, 200))}`, "POST");
    default: throw new Error(`no such tool: ${name}`);
  }
}

const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");

async function handle(m: any) {
  if (m?.id === undefined) return;
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id: m.id, result });
  switch (m.method) {
    case "initialize":
      return reply({ protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "incident-command", version: "1.0.0" } });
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
