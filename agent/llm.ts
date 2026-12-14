// Every LLM call in RUN goes through the Claude Code harness, run headless: `claude -p` with a JSON schema.
// No API key in this repo: the CLI uses whatever Claude Code login the machine has.
//
//   AGENT=off             no LLM calls at all (every agent falls back to plain code)
//   CLAUDE_BIN            path to the claude CLI (default: `claude` on PATH)
//   CLAUDE_CONFIG_DIR     passed through to the CLI as is (picks the Claude Code account)
//   AGENT_MODEL           planner + red team (default: sonnet)
//   AGENT_FAST_MODEL      depositor agents (default: haiku)
//
// The CLI runs in an empty temp folder with no settings, no project CLAUDE.md, no built-in tools and only the
// MCP servers a call asks for, so it can't touch this repo and starts fast (about 3-4 s for a short answer).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Load ../.env for keys the server didn't get from the shell (same rule as archil/config.ts: never overwrite).
const envFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]!;
  }
}
// archil/config.ts may have loaded the same .env first, without expanding "~": expand it for the paths we pass on.
for (const k of ["CLAUDE_CONFIG_DIR", "CLAUDE_BIN"]) {
  const v = process.env[k];
  if (v?.startsWith("~/")) process.env[k] = path.join(os.homedir(), v.slice(2));
}

export const agentEnabled = () => process.env.AGENT !== "off";
export const MODEL = () => process.env.AGENT_MODEL || "sonnet";
export const FAST_MODEL = () => process.env.AGENT_FAST_MODEL || "haiku";

export interface AskOptions {
  system: string;
  prompt: string;
  /** JSON Schema the answer must match (the CLI enforces it and returns `structured_output`). */
  schema: object;
  model?: string;
  timeoutMs?: number;
  /** MCP servers for this call only, in the CLI's `--mcp-config` shape: { mcpServers: { name: {command, args, env} } }. */
  mcpConfig?: object;
  /** Tools the call may use without asking, e.g. ["mcp__bank__withdraw"]. */
  allowedTools?: string[];
  /** Label for logs. */
  label?: string;
  /** Hard spending cap for this call (--max-budget-usd): a tool loop can't run away. */
  maxBudgetUsd?: number;
}

export interface AskResult<T> {
  data: T;
  ms: number;
  model: string;
  costUsd?: number;
  turns?: number;
}

export class LlmError extends Error {}

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "run-agent-"));

/** One headless Claude Code call. Resolves with the structured answer, or rejects (timeout, CLI missing, bad output). */
export function askClaude<T>(o: AskOptions): Promise<AskResult<T>> {
  if (!agentEnabled()) return Promise.reject(new LlmError("AGENT=off"));
  const model = o.model ?? MODEL();
  const args = [
    "-p",
    "--output-format", "json",
    "--model", model,
    "--system-prompt", o.system,
    "--json-schema", JSON.stringify(o.schema),
    "--no-session-persistence",
    "--setting-sources", "",
    "--strict-mcp-config",
    "--tools", "",
  ];
  if (o.mcpConfig) args.push("--mcp-config", JSON.stringify(o.mcpConfig));
  if (o.allowedTools?.length) args.push("--allowedTools", o.allowedTools.join(","));
  if (o.maxBudgetUsd) args.push("--max-budget-usd", String(o.maxBudgetUsd));
  const t0 = performance.now();
  const timeoutMs = o.timeoutMs ?? 30_000;

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(process.env.CLAUDE_BIN || "claude", args, { cwd: SCRATCH, env: process.env, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      reject(new LlmError(`could not start claude: ${String(e)}`));
      return;
    }
    let out = "";
    let err = "";
    let done = false;
    const finish = (fn: () => void) => { if (!done) { done = true; clearTimeout(timer); fn(); } };
    const timer = setTimeout(() => finish(() => { child.kill("SIGKILL"); reject(new LlmError(`${o.label ?? "claude"} timed out after ${timeoutMs} ms`)); }), timeoutMs);
    child.stdout.on("data", (b) => { out += b; });
    child.stderr.on("data", (b) => { err += b; });
    child.on("error", (e) => finish(() => reject(new LlmError(`could not start claude: ${e.message}`))));
    child.on("close", (code) => finish(() => {
      let j: any;
      try { j = JSON.parse(out); } catch {
        reject(new LlmError(`claude exited ${code}: ${(err || out).trim().slice(-300)}`));
        return;
      }
      if (j.is_error || j.subtype !== "success") { reject(new LlmError(`claude error: ${String(j.result ?? j.subtype).slice(0, 300)}`)); return; }
      let data = j.structured_output;
      if (data === undefined) { try { data = JSON.parse(j.result); } catch { /* below */ } }
      if (data === undefined || data === null) { reject(new LlmError("claude returned no structured output")); return; }
      resolve({ data: data as T, ms: Math.round(performance.now() - t0), model, costUsd: j.total_cost_usd, turns: j.num_turns });
    }));
    child.stdin.end(o.prompt);
  });
}

/** Trim and cap a string from the model. */
export const cap = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n).trim();
/** Clamp a number from the model; NaN becomes `lo`. */
export const clamp = (v: unknown, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
