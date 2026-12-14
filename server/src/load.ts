// Loads the sim and the Archil engine, and makes sure a missing, broken, partial or hung module never stops the demo.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { World } from "../../shared/types.ts";
import { ARCHIL_OFF, FIXTURE_ROOT, ROOT } from "./config.ts";
import { stubSim, type Sim } from "./sim-stub.ts";
import { fallbackEngine, type Emit, type Engine } from "./engine.ts";
import { logErr } from "./util.ts";

// Prefer p1's sim/ and p2's archil/ when they exist; otherwise run on local stand-ins.
// With RUN_FIXTURE_ROOT set, the same two files are read from that folder instead and the real ones are never imported.
const MODULE_ROOT = FIXTURE_ROOT || ROOT;

const envMs = (name: string, dflt: number) => { const n = Number(process.env[name]); return Number.isFinite(n) && n >= 1 ? n : dflt; };
/** A module that has not finished importing after this long is replaced by the stand-in. */
export const LOAD_TIMEOUT_MS = envMs("LOAD_TIMEOUT_MS", 10_000);
/** One engine beat (futures, diff, kill, rewind) gets this long before its stand-in runs instead. */
export const BEAT_TIMEOUT_MS = envMs("BEAT_TIMEOUT_MS", 6_000);

const SIM_FUNCTIONS = ["newWorld", "tick", "injectHeadline", "applyDefense"] as const;
const BEATS = ["runFutures", "showDiff", "killSandbox", "rewind"] as const;
// Every other function the engine has (init, onTick, onShock, onDefense, onReset, gate, ...; archil/CONTRACT.md) is optional
// and passed through untouched apart from a sync-throw guard. Collected generically so a new hook is never silently dropped.
function hookNames(e: object): string[] {
  const names = new Set<string>();
  for (let o: object | null = e; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const k of Object.getOwnPropertyNames(o)) {
      if (k !== "constructor" && !(BEATS as readonly string[]).includes(k) && typeof (e as Record<string, unknown>)[k] === "function") names.add(k);
    }
  }
  return [...names];
}

/** What is actually running and why. Read by /health. */
export const loadInfo: { sim: "real-adapter" | "real" | "stand-in"; engine: "real" | "stand-in"; reasons: string[] } = {
  sim: "stand-in", engine: "stand-in", reasons: [],
};

type Fn = (...args: unknown[]) => unknown;

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** Import `rel` under a timeout and check it has every function in `required`. Returns the module's export, or why not. */
async function loadModule<T extends object>(
  rel: string, label: string, pick: (m: any) => T | undefined, required: readonly string[],
): Promise<{ value?: T; reason: string }> {
  const file = path.join(MODULE_ROOT, rel);
  const standIn = (why: string) => `${label}: ${why}`;
  if (!fs.existsSync(file)) {
    console.log(`[server] ${label}: using stand-in (${rel} not found)`);
    return { reason: standIn(`${rel} not found`) };
  }
  try {
    const found = pick(await withTimeout(import(pathToFileURL(file).href), LOAD_TIMEOUT_MS, `import of ${rel}`));
    if (!found) {
      console.error(`[server] ${label}: ${rel} has no usable export, using stand-in`);
      return { reason: standIn(`${rel} has no usable export`) };
    }
    const missing = required.filter((k) => typeof (found as Record<string, unknown>)[k] !== "function");
    if (missing.length) {
      console.error(`[server] ${label}: ${rel} is partial (missing ${missing.join(", ")}), using stand-in`);
      return { reason: standIn(`${rel} is partial (missing ${missing.join(", ")})`) };
    }
    console.log(`[server] ${label}: loaded ${FIXTURE_ROOT ? "fixture " : ""}${rel}`);
    return { value: found, reason: "" };
  } catch (e) {
    console.error(`[server] ${label}: failed to load ${rel}, using stand-in`, e);
    return { reason: standIn(`${rel} failed to load (${e instanceof Error ? e.message : String(e)})`) };
  }
}

/**
 * Wraps the engine so a beat can never hang or throw: after `beatMs`, or on an error, the stand-in runs that one beat
 * (its events carry mode:"fallback" and `fallbackReason`), and anything the abandoned beat emits later is dropped.
 * Hooks pass straight through. Never given the stand-in itself: callers compare it by identity.
 */
export function wrapEngine(e: Engine, beatMs = BEAT_TIMEOUT_MS): Engine {
  const src = e as unknown as Record<string, Fn | undefined>;
  const out: Record<string, Fn> = {};
  for (const h of hookNames(e)) {
    out[h] = (...args) => {
      try { return src[h]!.apply(e, args); } catch (err) { logErr(`engine.${h}`)(err); return undefined; }
    };
  }
  if (ARCHIL_OFF) {
    // The world must say FALLBACK too, whichever module is loaded: /op reads it from here.
    const inner = out.init;
    out.init = (...args) => { (args[0] as World).archil.mode = "fallback"; return inner?.(...args); };
  }
  for (const name of BEATS) {
    out[name] = async (w: unknown, emit: unknown, ...rest: unknown[]) => {
      let open = true; // closed once this beat is abandoned, so a late straggler cannot write to the screen
      let timer: NodeJS.Timeout | undefined;
      let reason: string;
      try {
        const run = Promise.resolve().then(() => src[name]!.call(e, w, ((k: unknown, d: unknown) => { if (open) (emit as Fn)(k, d); }) as Emit, ...rest));
        return await Promise.race([
          run,
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${beatMs}ms`)), beatMs); }),
        ]);
      } catch (err) {
        open = false;
        reason = err instanceof Error ? err.message : String(err);
        console.warn(`[server] engine.${name} ${reason.startsWith("timed out") ? "" : "failed: "}${reason}; running the stand-in for this beat`);
      } finally { clearTimeout(timer); }
      try {
        const marked = (k: unknown, d?: object) => (emit as Fn)(k, { ...d, mode: "fallback", fallbackReason: reason });
        return await (fallbackEngine[name] as unknown as Fn)(w, marked, ...rest);
      } catch (err) { logErr(`engine.${name} stand-in`)(err); return undefined; }
    };
  }
  return out as unknown as Engine;
}

/** Adapts the sim when it is the real one (it has applyInPlace and drainEvents) and `adapt` is true. Fixtures and stand-ins are never adapted. */
export async function adaptIfReal(found: Sim, adapt: boolean): Promise<{ sim: Sim; kind: "real-adapter" | "real"; reason?: string }> {
  const raw = found as unknown as Record<string, unknown>;
  if (!adapt || typeof raw.applyInPlace !== "function" || typeof raw.drainEvents !== "function") return { sim: found, kind: "real" };
  try {
    // Dynamic: sim-adapter.ts statically imports sim/index.ts, which must not load when the sim is missing or broken.
    const { simAdapter } = await withTimeout(import("./sim-adapter.ts"), LOAD_TIMEOUT_MS, "import of sim-adapter.ts");
    return { sim: simAdapter, kind: "real-adapter" };
  } catch (e) {
    console.error("[server] sim: adapter failed to load, using the sim as it is (its events will not be emitted)", e);
    return { sim: found, kind: "real", reason: `sim: adapter failed to load (${e instanceof Error ? e.message : String(e)})` };
  }
}

async function resolveSim(): Promise<Sim> {
  const r = await loadModule<Sim>("sim/index.ts", "sim", (m) => (m.newWorld ? m : m.sim), SIM_FUNCTIONS);
  if (!r.value) { loadInfo.reasons.push(r.reason); return stubSim; }
  const a = await adaptIfReal(r.value, !FIXTURE_ROOT);
  loadInfo.sim = a.kind;
  if (a.reason) loadInfo.reasons.push(a.reason);
  return a.sim;
}

async function resolveEngine(): Promise<Engine> {
  const r = await loadModule<Engine>("archil/index.ts", "archil", (m) => m.engine ?? m.default, BEATS);
  if (!r.value) {
    loadInfo.reasons.push(r.reason);
    if (ARCHIL_OFF) loadInfo.reasons.push("ARCHIL=off: using the server stand-in");
    return fallbackEngine; // as is, never wrapped: callers compare by identity
  }
  loadInfo.engine = "real";
  if (ARCHIL_OFF) loadInfo.reasons.push("ARCHIL=off: the engine runs its local beats, every event marked fallback");
  return wrapEngine(r.value);
}

export const sim: Sim = await resolveSim();
export const engine: Engine = await resolveEngine();
// ARCHIL=off keeps the real module loaded (it handles the switch itself), so the mode must not look only at which engine it is.
export const engineMode = engine === fallbackEngine || ARCHIL_OFF ? "fallback" : "live";

console.log(`[server] active: sim=${loadInfo.sim}, engine=${loadInfo.engine} (${engineMode})${loadInfo.reasons.length ? `, because ${loadInfo.reasons.join("; ")}` : ""}`);
