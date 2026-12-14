// RUN Archil engine. The server auto-loads this file (`engine` export) in
// place of its fallback. Contract: ./contract.ts and ./CONTRACT.md.
//
// Every demo beat maps to a real Archil primitive:
//   onTick      → bank state saved to the shared disk (bank/*.json)
//   onShock     → checkpoint pre-headline-<tag>
//   runFutures  → 20 parallel serverless execs reading that state
//   onDefense   → checkpoints pre-brake-<tag> / post-brake-<tag> + decision via worker sandbox
//   showDiff    → checkpoint diff pre-brake → post-brake
//   killSandbox → stop+delete the worker sandbox, replacement on same disk, recount decisions
//   rewind      → branch from pre-headline-<tag>, read the bank back from it
// Every RUN beat is also written to the MongoDB Atlas ledger (./ledger.ts): the independent
// auditor the kill test checks against. Fire-and-forget, off without MONGODB_URI.
// ARCHIL=off (emergency only) runs the same beats locally, every event marked mode:"fallback".
import type { World } from "../shared/types.ts";
import type { ArchilEngine, DefenseWhen, Emit } from "./contract.ts";
import { cfg, SESSION, log, now, ms } from "./config.ts";
import { StateSync, writeJson } from "./state.ts";
import { checkpoint } from "./checkpoint.ts";
import { runFuturesLive, runFuturesOffline, uploadRuntime } from "./futures.ts";
import { showDiffLive, showDiffOffline } from "./diff.ts";
import { rewindLive } from "./rewind.ts";
import { Worker } from "./worker.ts";
import { Brain, honestyGate } from "../agent/index.ts";
import { openLedger } from "./ledger.ts";

// One "tag" per attack, so checkpoint/branch names never repeat (Archil can't delete them).
let attack = 0;
const tag = (w: World) => `${(w.runId || "run").replace(/[^A-Za-z0-9_-]/g, "")}-${SESSION}${attack}`;

// ── MongoDB ledger (independent auditor; Archil stays the source of truth) ──
const ledger = openLedger();
let offTag = ""; // the offline engine's attack tag (the live engine uses cur.tag)
const ledgerRun = (w: World) => `${(w.runId || "run").replace(/[^A-Za-z0-9_-]/g, "")}-${SESSION}`;
const ledgerAttack = () => (cfg.live ? cur.tag : offTag) || "none";
/** Queue one ledger entry. Sync and never throws: safe anywhere on the demo path. */
function audit(w: World, kind: string, data: Record<string, unknown> = {}) {
  ledger.record(ledgerRun(w), ledgerAttack(), kind, data, w.tick);
}

function telemetry(w: World, patch: Partial<World["archil"]>) {
  w.archil = { ...w.archil, mode: cfg.live ? "live" : "fallback", diskId: cfg.live ? cfg.diskId : "offline", ...patch };
}

// ── live engine ──────────────────────────────────────────────────────────────
const sync = new StateSync();
const worker = new Worker();
let cur = { tag: "", preHeadline: "", preBrake: "", postBrake: "" };
// In-flight defense hooks, so show_diff waits for them instead of taking the checkpoints twice.
let defenseRunning: Promise<void> = Promise.resolve();
// Checkpoint names are single-use on Archil: take each name at most once.
const taken = new Map<string, Promise<unknown>>();
const decisions: unknown[] = [];

function safeCheckpoint(w: World, name: string) {
  if (!taken.has(name)) {
    // A failed checkpoint is forgotten, so the next beat that needs it tries again instead of using a name that doesn't exist.
    const p = takeCheckpoint(w, name).then((r) => { if (r === null) taken.delete(name); return r; });
    taken.set(name, p);
  }
  return taken.get(name)!;
}

async function takeCheckpoint(w: World, name: string) {
  try {
    await sync.flush(w);
    const r = await checkpoint(name);
    telemetry(w, { lastCheckpoint: name, branch: "main" });
    return r;
  } catch (e) {
    log("checkpoint failed:", String(e).slice(0, 300));
    return null;
  }
}

/** If the server never called onShock (no hooks yet), make sure a pre-headline checkpoint exists. */
async function ensureAttack(w: World) {
  if (cur.preHeadline) return;
  attack++;
  cur = { tag: tag(w), preHeadline: `pre-headline-${tag(w)}`, preBrake: "", postBrake: "" };
  await safeCheckpoint(w, cur.preHeadline);
}

async function defense(w: World, when: DefenseWhen, decision?: { move?: string; reason?: string; [k: string]: unknown }) {
  await ensureAttack(w);
  if (when === "pre") {
    cur.preBrake = `pre-brake-${cur.tag}`;
    await safeCheckpoint(w, cur.preBrake);
    return;
  }
  const d = { move: decision?.move ?? "Recall + Brake", reason: decision?.reason ?? "no futures result recorded", tick: w.tick, brakeOn: w.bank.brakeOn, ...(decision ?? {}) };
  decisions.push(d);
  audit(w, "decision", d);
  // The worker sandbox records it in the background: a slow sandbox never holds up the beat.
  worker.pending = worker.record(d).catch((e) => log("worker record:", String(e).slice(0, 200)));
  await writeJson("bank/decisions.json", decisions);
  cur.postBrake = `post-brake-${cur.tag}`;
  await safeCheckpoint(w, cur.postBrake);
  }

const live: ArchilEngine = {
  async init(w) {
  telemetry(w, { branch: "main", lastCheckpoint: "", sandboxesKilled: 0, decisionsLost: 0 });
  await Promise.all([uploadRuntime(), sync.flush(w)]).catch((e) => log("init:", String(e).slice(0, 200)));
  log(`live on ${cfg.diskId} (session ${SESSION})`);
  },

  onTick(w) {
  sync.onTick(w);
  },

  async onShock(w, headline) {
  attack++;
  cur = { tag: tag(w), preHeadline: `pre-headline-${tag(w)}`, preBrake: "", postBrake: "" };
  // New attack: clean decision log + forensics, so old runs never leak into this run's diff.
  decisions.length = 0;
  worker.newAttack(cur.tag);
  await Promise.all([
    writeJson("bank/decisions.json", []),
    writeJson("bank/forensics.json", {}),
    headline ? writeJson("bank/headline.json", headline) : null,
  ]).catch((e) => log("shock reset:", String(e).slice(0, 200)));
  await safeCheckpoint(w, cur.preHeadline);
  worker.ensure().catch((e) => log("worker boot:", String(e).slice(0, 200))); // ready before the kill beat
  },

  async runFutures(w, emit, opts) {
  w.phase = "futures";
  await ensureAttack(w);
  try {
    await runFuturesLive(w, emit, cur.preHeadline, cur.tag, opts as any);
  } catch (e) {
    log("futures failed, running offline:", String(e).slice(0, 300));
    await runFuturesOffline(w, emit, opts as any);
  }
  },

  onDefense(w, when: DefenseWhen, decision) {
  const p = defenseRunning.then(() => defense(w, when, decision));
  defenseRunning = p.catch(() => {});
  return p;
  },

  async showDiff(w, emit) {
  await defenseRunning; // a defense still being saved finishes first
  if (!cur.preBrake || !cur.postBrake) {
    // Defense hooks not wired yet: take both ends now so the beat still shows a real diff.
    await live.onDefense!(w, "pre");
    await live.onDefense!(w, "post");
  }
  try {
    emit("archil_diff", { ...(await showDiffLive(cur.preBrake, cur.postBrake)) });
  } catch (e) {
    log("diff failed:", String(e).slice(0, 300));
    emit("archil_diff", { ...showDiffOffline({}, {}), error: String(e).slice(0, 200) });
  }
  },
  async killSandbox(w, emit) {
  // Independent check: count this attack's decisions in the Atlas ledger, in parallel with the
  // kill (capped at 1.5 s from now, so it never holds the beat longer than that).
  const ledgerCheck = ledger.check(ledgerRun(w), ledgerAttack(), "decision", decisions.length, 1500);
  try {
    const r = await worker.kill(decisions.length);
    w.archil.sandboxesKilled++;
    w.archil.decisionsLost += r.decisionsLost;
    const lc = await ledgerCheck;
    emit("archil_kill", { ...r, sandboxesKilled: w.archil.sandboxesKilled, decisionsLost: w.archil.decisionsLost, mode: "live", ...lc });
    audit(w, "kill", { ...r, ...lc });
  } catch (e) {
    log("kill failed:", String(e).slice(0, 300));
    const lc = await ledgerCheck;
    emit("archil_kill", { sandboxesKilled: w.archil.sandboxesKilled, decisionsLost: w.archil.decisionsLost, recoveryMs: 0, error: String(e).slice(0, 200), mode: "fallback", ...lc });
  }
  },

  async rewind(w, emit) {
  w.phase = "rewinding";
  await ensureAttack(w);
  try {
    const { world, data } = await rewindLive(cur.preHeadline, `rewind-${cur.tag}`);
    telemetry(w, { branch: data.branch, lastCheckpoint: cur.preHeadline });
    emit("rewind", { ...data });
    if (world) {
      world.archil = { ...w.archil }; // keep kills/branch telemetry across the rewind
      return world;
    }
  } catch (e) {
    log("rewind failed:", String(e).slice(0, 300));
    emit("rewind", { branch: `rewind-${cur.tag}`, fromCheckpoint: cur.preHeadline, error: String(e).slice(0, 200), mode: "fallback" });
  }
  },

  onReset(w) {
  cur = { tag: "", preHeadline: "", preBrake: "", postBrake: "" };
  decisions.length = 0;
  writeJson("bank/decisions.json", []).catch(() => {});
  telemetry(w, { branch: "main", lastCheckpoint: "" });
  },
};

// ── offline engine (ARCHIL=off, stage Wi-Fi emergency only) ──────────────────
let offPre: World | null = null, offPreBrake: World | null = null, offPostBrake: World | null = null;
const offline: ArchilEngine = {
  async init(w) { telemetry(w, { branch: "main" }); log("ARCHIL=off: offline fallback engine"); },
  onTick() {},
  async onShock(w) { offPre = structuredClone(w); attack++; offTag = tag(w); },
  async runFutures(w, emit, opts) { w.phase = "futures"; await runFuturesOffline(w, emit, opts as any); },
  async onDefense(w, when, decision) {
  if (when === "pre") { offPreBrake = structuredClone(w); return; }
  offPostBrake = structuredClone(w);
  audit(w, "decision", { move: decision?.move ?? "Recall + Brake", reason: decision?.reason ?? "no futures result recorded", tick: w.tick, brakeOn: w.bank.brakeOn, ...(decision ?? {}) });
  },
  async showDiff(_w, emit) { emit("archil_diff", { ...showDiffOffline(offPreBrake, offPostBrake) }); },
  async killSandbox(w, emit) {
  w.archil.sandboxesKilled++;
  emit("archil_kill", { sandboxesKilled: w.archil.sandboxesKilled, decisionsLost: w.archil.decisionsLost, recoveryMs: 0, mode: "fallback", ledgerMode: "off" });
  },
  async rewind(w, emit) {
  w.phase = "rewinding";
  emit("rewind", { branch: "offline", fromCheckpoint: "pre-headline", ms: 0, restoredTick: offPre?.tick ?? -1, mode: "fallback" });
  return offPre ? structuredClone(offPre) : undefined;
  },
  onReset() { offPre = offPreBrake = offPostBrake = null; },
};

// ── RUN brain (agent/) on top of either engine ───────────────────────────────
// The brain is plain code, so it runs in both modes. It watches every tick and
// emits spike → trace → trust on its own (needs the emit passed to init), and
// answers the honesty gate. In live mode its conclusions go to the Archil disk
// (bank/forensics.json), so they are in every checkpoint and in the diff.
const brain = new Brain();
let broadcast: Emit | null = null;
// Ledger outcome tracking: the server swaps in a new World object on rewind/reset.
let tickWorld: World | null = null, wasFailed = false, replayPending = false;

function saveForensics(extra: Record<string, unknown> = {}) {
  if (!cfg.live) return;
  writeJson("bank/forensics.json", { ...brain.forensics(), ...extra }).catch((e) => log("forensics:", String(e).slice(0, 200)));
}

function withBrain(base: ArchilEngine): ArchilEngine {
  return {
    ...base,
    async init(w, emit) {
      if (emit) broadcast = emit;
      brain.reset();
      await base.init?.(w, emit);
    },
    onTick(w) {
      base.onTick?.(w);
      if (w !== tickWorld) {
        tickWorld = w;
        wasFailed = w.bank.failed;
        // First tick after a rewind: the server has set RUN on/off by now.
        if (replayPending) { replayPending = false; audit(w, "replay", { safetyOn: w.safety }); }
      }
      if (w.bank.failed && !wasFailed) audit(w, "bank_failed", { safetyOn: w.safety, cash: w.bank.cash });
      wasFailed = w.bank.failed;
      const beats = brain.observe(w);
      if (!beats.length) return;
      for (const b of beats) broadcast?.(b.kind, b.data);
      saveForensics();
    },
    async onShock(w, headline) {
      brain.reset(); // new attack
      replayPending = false;
      await base.onShock?.(w, headline);
      audit(w, "shock", { text: headline?.text ?? "", poster: headline?.poster ?? "", safetyOn: w.safety });
    },
    runFutures(w, emit, opts) {
      return base.runFutures(w, (kind, data) => {
        if (kind === "futures_complete" && data) {
          const { winner, winnerId, survivedByMove, medianMs, p95Ms, ok, mode } = data;
          audit(w, "futures", { winner, winnerId, survivedByMove, medianMs, p95Ms, ok, mode });
        }
        emit(kind, data);
      }, opts);
    },
    async rewind(w, emit) {
      const world = await base.rewind(w, (kind, data) => {
        if (kind === "rewind" && data) {
          const { branch, fromCheckpoint, ms, restoredTick, mode, error } = data;
          audit(w, "rewind", { branch, fromCheckpoint, ms, restoredTick, mode, error });
        }
        emit(kind, data);
      });
      replayPending = true;
      return world;
    },
    gate(w, message, emit) {
      const r = honestyGate(w, message, brain.lastTrust);
      const out = emit ?? broadcast;
      if (r.blocked) {
        out?.("blocked", { ...r, trustScore: brain.lastTrust?.score ?? null });
        audit(w, "blocked", { claim: r.claim, rule: r.rule, reason: r.reason, rewrite: r.rewrite, trustScore: brain.lastTrust?.score ?? null });
      }
      saveForensics({ gate: r });
      return r;
    },
    onReset(w) {
      brain.reset();
      replayPending = false;
      base.onReset?.(w);
    },
  };
}

export const engine: ArchilEngine = withBrain(cfg.live ? live : offline);
export default engine;
export { brain };

/** For the harness/shutdown: stop the worker sandbox so nothing keeps running. */
export async function shutdown() {
  await ledger.flush();
  await worker.stop();
}
export { now, ms };
