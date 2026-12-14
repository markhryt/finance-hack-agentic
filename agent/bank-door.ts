// The Bank Door: a tiny MCP server (stdio, JSON-RPC 2.0, one JSON message per line) that gives an LLM depositor agent
// the same buttons a banking app would. Claude Code starts one per agent turn (agent/llm.ts --mcp-config). Every tool
// is a call to the RUN server's /agent-door API, so the bank's rules apply in code, not in the prompt: `withdraw` joins
// the real line and is paid at whatever pace the Brake allows.
//
// env: DOOR_URL (http://127.0.0.1:<port>), DOOR_TOKEN (per server boot), AGENT_ID (the depositor id)
import { verifyStatement } from "./attest.ts";

const URL_ = process.env.DOOR_URL ?? "";
const TOKEN = process.env.DOOR_TOKEN ?? "";
const AGENT = process.env.AGENT_ID ?? "";

const ALL_TOOLS = [
  { name: "read_news", description: "The latest posts on the news feed everyone's agents read, newest first.", inputSchema: { type: "object", properties: {} } },
  { name: "check_account", description: "Your balance at First City Bank, whether you are in the withdrawal line, and the bank's status.", inputSchema: { type: "object", properties: {} } },
  { name: "read_bank_statement", description: "The bank's current public statement, and whether it carries a signature.", inputSchema: { type: "object", properties: {} } },
  { name: "verify_bank_statement", description: "Check the bank statement's Ed25519 signature against the bank's published public key. Tells you if the statement really comes from the bank and was not altered.", inputSchema: { type: "object", properties: {} } },
  { name: "line_trend", description: "How the bank's withdrawal line, payouts and cash changed, one sample a second over the last 15 seconds, oldest first. Shows whether a run is actually happening, whatever the news says.", inputSchema: { type: "object", properties: {} } },
  { name: "withdraw", description: "Join the withdrawal line to take your whole balance out. You are paid in order; the bank may pace payouts.", inputSchema: { type: "object", properties: {} } },
];

let currentTool = "";
// Only the tools this agent was given (DOOR_TOOLS); the server refuses the others too.
const GIVEN = (process.env.DOOR_TOOLS ?? "").split(",").filter(Boolean);
const TOOLS = GIVEN.length ? ALL_TOOLS.filter((t) => GIVEN.includes(t.name)) : ALL_TOOLS;

async function door(path: string, method = "GET"): Promise<any> {
  const res = await fetch(`${URL_}/agent-door/${path}${path.includes("?") ? "&" : "?"}agent=${encodeURIComponent(AGENT)}&tool=${currentTool}`, {
    method,
    headers: { "x-door-token": TOKEN },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body;
}

async function callTool(name: string): Promise<unknown> {
  if (!TOOLS.some((t) => t.name === name)) throw new Error(`no such tool: ${name}`);
  currentTool = encodeURIComponent(name);
  switch (name) {
    case "read_news": return door("news");
    case "check_account": return door("account");
    case "line_trend": return door("trend");
    case "read_bank_statement": {
      const s = await door("statement");
      return { text: s.text, signed: !!s.attestation };
    }
    case "verify_bank_statement": {
      const [s, k] = await Promise.all([door("statement"), door("key")]);
      const v = verifyStatement(s.attestation, k.publicKeyPem, s.text);
      await door(`verified?valid=${v.valid ? 1 : 0}`, "POST").catch(() => {});
      return { statement: s.text, valid: v.valid, detail: v.reason };
    }
    case "withdraw": return door("withdraw", "POST");
    default: throw new Error(`unknown tool ${name}`);
  }
}

const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");

async function handle(m: any) {
  if (m?.id === undefined) return; // notifications (initialized, cancelled): nothing to answer
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id: m.id, result });
  const fail = (code: number, message: string) => send({ jsonrpc: "2.0", id: m.id, error: { code, message } });
  switch (m.method) {
    case "initialize":
      return reply({
        protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "bank-door", version: "1.0.0" },
      });
    case "ping": return reply({});
    case "tools/list": return reply({ tools: TOOLS });
    case "tools/call":
      try {
        const out = await callTool(String(m.params?.name));
        return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
      } catch (e) {
        return reply({ content: [{ type: "text", text: `error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });
      }
    default: return fail(-32601, `method not found: ${m.method}`);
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
