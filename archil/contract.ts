// ─────────────────────────────────────────────────────────────────────────────
// RUN Archil engine: the contract between the server (p4), the screen (p3),
// the sim (p1) and the Archil engine (p2). Human-readable version: CONTRACT.md.
//
// Rules:
//  • Additive only. Everything the server already calls keeps its name and
//    signature; every new method is optional, so the server calls it as
//    `engine.onShock?.(world)` and old code keeps working.
//  • Event names come from shared/types.ts (locked). Payload fields below are
//    a superset of what the server's fallback engine already emits, so a screen
//    built against the fallback works unchanged.
//  • `mode: "live"` = real Archil call; `mode: "fallback"` = ARCHIL=off
//    emergency path. Never send "live" for something Archil did not do.
// ─────────────────────────────────────────────────────────────────────────────
import type { Event, World } from "../shared/types.ts";
import type { GateResult } from "../agent/index.ts";
export type { GateResult, SpikeData, TraceData, TrustData } from "../agent/index.ts";

/** How the engine talks to the screen. Same as server/src/engine.ts `Emit`. */
export type Emit = (kind: Event["kind"], data?: Record<string, unknown>) => void;

/** Which side of `sim.applyDefense` the server is on. */
export type DefenseWhen = "pre" | "post";

/**
 * What the server (p4) calls. The first four already exist in the server's
 * `Engine` interface; the rest are the optional additions.
 */
export interface ArchilEngine {
  // ── existing (server/src/engine.ts) ─────────────────────────────────────
  /** Operator "Run 20 Futures". Emits futures_start, 20× future_done, futures_complete. */
  // opts.plans: the grid's columns (defense agent + playbook baselines); opts.scenarioRumors: the red team's follow-ups.
  runFutures(w: World, emit: Emit, opts?: { plans?: unknown[]; scenarioRumors?: unknown }): Promise<void>;
  /** Operator "Show Archil Diff". Emits archil_diff (pre-brake → post-brake). */
  showDiff(w: World, emit: Emit): Promise<void>;
  /** Operator "Kill RUN Sandbox". Emits archil_kill. Mutates w.archil.sandboxesKilled / decisionsLost. */
  killSandbox(w: World, emit: Emit): Promise<void>;
  /**
   * Operator "Archil Rewind". Emits rewind. NEW: resolves to the World read
   * back from the Archil rewind branch (state as of the pre-headline
   * checkpoint). The server should load it instead of its in-memory clone,
   * and fall back to the clone when this resolves to undefined.
   */
  rewind(w: World, emit: Emit): Promise<World | void>;

  // ── new, optional ────────────────────────────────────────────────────────
  /**
   * Once at server start (and after reset). Connects to the disk, uploads the
   * futures runtime. Never throws. Pass the server's broadcast `emit` so RUN's
   * brain can send spike → trace → trust on its own as it detects them.
   */
  init?(w: World, emit?: Emit): Promise<void>;
  /**
   * Honesty gate (operator "Trigger Blocked Lie", or any message the bank is
   * about to send). Synchronous, < 1 ms. Emits "blocked" when it blocks.
   * The server should set `w.bank.message = result.rewrite`.
   */
  gate?(w: World, message: string, emit?: Emit): GateResult;
  /**
   * Every server tick (250 ms). MUST return immediately: the engine copies the
   * world and saves it to the Archil disk in the background (at most ~1/s).
   */
  onTick?(w: World): void;
  /**
   * Right BEFORE the headline is injected (await it; ~150–400 ms). Saves the
   * world and takes the `pre-headline-<tag>` checkpoint that rewind branches from.
   */
  onShock?(w: World, headline?: { text: string; poster: string }): Promise<void>;
  /**
   * Await `onDefense(w, "pre")` right before `sim.applyDefense(w)` and
   * `onDefense(w, "post")` right after. Takes `pre-brake-<tag>` /
   * `post-brake-<tag>` (the two ends of the diff) and records RUN's decision.
   */
  onDefense?(w: World, when: DefenseWhen, decision?: { move: string; reason?: string; [k: string]: unknown }): Promise<void>;
  /** Operator "Reset". Starts a fresh tag so new checkpoint names never collide. */
  onReset?(w: World): void;
}

// ── Event payloads (screen reads these) ─────────────────────────────────────

/** Grid position: 5 moves (columns) × 4 worlds (rows). index = world * 5 + moveIndex. */
export interface FutureCell {
  index: number;        // 0..19
  move: string;         // display label, e.g. "Recall + Brake"
  moveId: string;       // sim id, e.g. "recall_brake"
  world: number;        // 0..3 (row)
  scenario: string;     // sim id, e.g. "rumor_worse"
  source?: string;      // "playbook" (hand-written move) or "agent" (written by the defense agent)
}

export interface FuturesStartData {
  total: 20;
  checkpoint: string;   // the Archil checkpoint all 20 futures read from
  diskId: string;
  cells: FutureCell[];  // all 20 cells up front so the grid can draw before results land
  mode: "live" | "fallback";
}

export interface FutureDoneData extends FutureCell {
  ms: number;           // real Archil-measured time for this run (timing.totalMs); local ms in fallback
  wallMs: number;       // round trip seen by the server
  queueMs?: number;     // Archil's queue time for the run that answered
  hedged?: boolean;     // true = the first run was slow, a second identical Archil run answered first
  survived: boolean;
  cashLeftPct: number;  // 0..100, bank cash at the end vs start
  keptPct?: number;     // cash + assets - Fed loans at the end vs before the move (fire sales lose, loans don't count)
  failedAtTick: number | null;
  resultPath: string;   // file on the Archil disk this future wrote
  error?: string;       // set if the run failed; tile should show "ERR", never a fake result
  mode: "live" | "fallback";
}

export interface FuturesCompleteData {
  winner: string;               // move label, e.g. "Recall + Brake"
  winnerId: string;
  survivedByMove: Record<string, number>; // label → worlds survived (0..4)
  results?: { id: string; label: string; survived: number; worlds: number; cashPct: number; keptPct?: number }[];
  winnerPlan?: unknown | null;  // the winning plan in full (its actions), so the server applies exactly what was tested
  winnerSurvived?: number;
  medianMs: number;
  p95Ms: number;
  totalMs: number;              // first launch → last result
  ok: number;                   // runs that returned a result
  mode: "live" | "fallback";
}

export interface ArchilDiffData {
  diskId: string;
  branch: string;               // "main" (root)
  from: string;                 // checkpoint names
  to: string;
  files: Array<{
    path: string;
    change: "added" | "removed" | "modified" | "renamed" | "copied";
    sizeBefore?: number;
    sizeAfter?: number;
    lines: string[];            // human-readable field changes, e.g. "bank.brakeOn: false → true"
  }>;
  ms: number;                   // diff API time incl. checkpoint_not_flushed retries
  mode: "live" | "fallback";
}

export interface ArchilKillData {
  sandboxesKilled: number;
  decisionsLost: number;        // verified by recounting decisions on the disk from the new sandbox
  decisionsOnDisk: number;
  killedSandbox: string;
  newSandbox: string;
  recoveryMs: number;           // kill start → replacement answered
  mode: "live" | "fallback";
}

export interface RewindData {
  diskId: string;
  branch: string;               // new Archil branch, e.g. "rewind-run-1-mxk2a1"
  fromCheckpoint: string;       // "pre-headline-…"
  ms: number;                   // branch create + state read
  restoredTick: number;
  mode: "live" | "fallback";
}

// Labels shown on screen for p1's move ids (order = grid columns).
export const MOVE_LABELS: Record<string, string> = {
  do_nothing: "Do nothing",
  raise_rate: "Raise rate",
  brake_only: "Brake",
  recall_brake: "Recall + Brake",
  lie_guaranteed: "Lie",
};
