// Environment and constants. Shared and read-only: no other module reassigns anything from here.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Test hook: load sim/index.ts and archil/index.ts from this folder instead of ROOT. Static files (phone/, screen/dist) still come from ROOT.
export const FIXTURE_ROOT = process.env.RUN_FIXTURE_ROOT ? path.resolve(process.env.RUN_FIXTURE_ROOT) : "";
export const PORT = Number(process.env.PORT ?? 8080); // PORT=0 picks a free port; the bound port is printed at startup
export const OP_KEY = process.env.OP_KEY ?? "";
export const PUBLIC_URL = (process.env.PUBLIC_URL ?? "").replace(/\/+$/, "");
export const ARCHIL_OFF = process.env.ARCHIL === "off";
export const LADDER_ON = process.env.LADDER !== "off"; // the graded response (ladder.ts); LADDER=off keeps the demo as it was: bullet-time hold, then one click
const tickMs = Number(process.env.TICK_MS);
export const TICK_MS = Number.isFinite(tickMs) && tickMs >= 1 ? tickMs : 250;
export const HEARTBEAT_MS = 15_000;
export const HOOK_TIMEOUT_MS = 2_500; // an Archil hook may never stall a demo beat
export const INIT_TIMEOUT_MS = 20_000;
export const HEADLINE_COOLDOWN_MS = 4_000;
export const MAX_HEADLINE_CHARS = 280;
export const MAX_HEADLINE_WORDS = 30;
export const MAX_PLAYERS = 150;
export const MAX_WS_PAYLOAD = 8 * 1024;
export const MAX_BUFFERED = 512 * 1024;
// Unique per server boot: Archil checkpoint and branch names can never be deleted, so run ids must not repeat after a restart.
export const BOOT = Date.now().toString(36);
// The bank's display name, in one place. "First City Bank" is a real bank (docs/research/round7-findings/FINDINGS.md section 5), so the team may rename it.
export const BANK_NAME = "First City Bank";
export const BACKUP_HEADLINE = `BREAKING: ${BANK_NAME} freezes withdrawals after regulators find a hidden $2B hole. Sources say customers have hours to get their money out.`;
export const FALSE_CLAIM = "ALL DEPOSITS 100% GUARANTEED!";

if (ARCHIL_OFF) console.log("[server] ARCHIL=off: Archil numbers on screen are NOT measured and must be labelled FALLBACK");
if (!OP_KEY) console.warn("[server] WARNING: OP_KEY is not set, so /op is open to anyone who can reach this URL");
// A public URL without OP_KEY lets any visitor kill the sandbox, rewind or reset the demo and burn Archil calls: refuse to start.
if (!OP_KEY && PUBLIC_URL && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(PUBLIC_URL) && process.env.ALLOW_OPEN_OP !== "1") {
  console.error("[server] PUBLIC_URL is set but OP_KEY is not. Set OP_KEY (or ALLOW_OPEN_OP=1 to override for a private rehearsal).");
  process.exit(1);
}

// AGENTS_SHOWCASE=on: every agent at once (the commander runs the response, copycats hit the live feed). Explicit
// settings win: this only fills in what is unset.
if (process.env.AGENTS_SHOWCASE === "on") {
  for (const [k, v] of Object.entries({ COMMANDER: "on", COPYCATS: "on", PLANNER_TOOLS: "on", INVESTIGATOR: "on", DEPOSITOR_AGENTS: "on" })) process.env[k] ??= v;
}
