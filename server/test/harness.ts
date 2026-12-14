// Starts the real server (src/index.ts) as a child process against a fixture folder holding stand-in sim/ and archil/.
// Every test gets its own process, so every test gets a fresh world.
import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ENTRY = path.resolve(here, "../src/index.ts");
/** Fixture root holding the stand-in sim and Archil engine. Tests must never load the real archil/index.ts. */
export const FIXTURES = path.join(here, "fixtures");

/** Fixture root pairing the real sim with the stand-in RUN brain (spike, trace, trust on a fixed schedule). No Archil. */
export const RUN_BRAIN_ROOT = path.join(FIXTURES, "roots", "run-brain");
export type TrustVerdict = "LIKELY FAKE" | "UNVERIFIED" | "PLAUSIBLE";
const VERDICTS: readonly TrustVerdict[] = ["LIKELY FAKE", "UNVERIFIED", "PLAUSIBLE"];

export interface RunningServer {
  port: number;
  base: string; // http://127.0.0.1:<port>
  wsBase: string; // ws://127.0.0.1:<port>
  log: () => string; // everything the server wrote to stdout and stderr so far
  stop: () => Promise<void>;
}

export interface StartOptions {
  fixtureRoot: string; // required: there is deliberately no default that could reach the real sim or Archil
  tickMs?: number;
  env?: Record<string, string>;
}

export async function startServer(opts: StartOptions): Promise<RunningServer> {
  if (!opts.fixtureRoot) throw new Error("startServer needs a fixtureRoot: tests must never load the real sim/ or archil/");
  // Explicit allowlist, not process.env: no ARCHIL_* or other credentials can reach the child, and ARCHIL=off is not needed.
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "",
    PORT: "0", TICK_MS: String(opts.tickMs ?? 10), RUN_FIXTURE_ROOT: path.resolve(opts.fixtureRoot),
    AGENT: "off", // no Claude Code calls from tests unless a test asks (it can point CLAUDE_BIN at a fake)
    RUN_MEMORY_DIR: path.join(os.tmpdir(), `run-memory-test-${process.pid}`), // never the real agent memory
    ...opts.env,
  };
  const child: ChildProcess = spawn(process.execPath, [SERVER_ENTRY], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not print its port within 15s. Output:\n${out}`)), 15_000);
    const onData = (b: Buffer) => {
      out += b.toString();
      const m = /http:\/\/0\.0\.0\.0:(\d+)/.exec(out);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", (b: Buffer) => { out += b.toString(); });
    exited.then((code) => { clearTimeout(timer); reject(new Error(`server exited with code ${code} before listening. Output:\n${out}`)); });
  });
  return {
    port, base: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}`,
    log: () => out,
    stop: async () => {
      if (child.exitCode === null) { child.kill("SIGTERM"); await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]); }
      if (child.exitCode === null) { child.kill("SIGKILL"); await exited; }
    },
  };
}

export interface RunBrainOptions {
  verdict?: TrustVerdict; // the Trust verdict the stand-in emits; default "LIKELY FAKE" (not PLAUSIBLE)
  delaysMs?: [spike: number, trace: number, trust: number]; // after the Headline; default [2500, 3500, 4500]
  tickMs?: number;
  env?: Record<string, string>;
}

/** Starts the server on RUN_BRAIN_ROOT. After a Shock the stand-in emits RUN's `spike` ({detected: true}), `trace` and `trust`. */
export function startRunBrainServer(opts: RunBrainOptions = {}): Promise<RunningServer> {
  if (opts.verdict !== undefined && !VERDICTS.includes(opts.verdict)) throw new Error(`unknown Trust verdict "${opts.verdict}"`);
  const env: Record<string, string> = { ...opts.env };
  if (opts.verdict) env.RUN_BRAIN_VERDICT = opts.verdict;
  if (opts.delaysMs) env.RUN_BRAIN_DELAYS_MS = opts.delaysMs.join(",");
  return startServer({ fixtureRoot: RUN_BRAIN_ROOT, tickMs: opts.tickMs, env });
}
