// Archil beats. p2 replaces these with real Archil calls; this fallback keeps /op usable (ARCHIL=off).
import type { Event, World } from "../../shared/types.ts";

export type Emit = (kind: Event["kind"], data?: Record<string, unknown>) => void;

export interface PlanLike { id: string; label: string; source?: string }
export interface FuturesOpts { plans?: PlanLike[]; scenarioRumors?: unknown }

export interface GateResult { blocked: boolean; claim: string; rule?: string; reason: string; rewrite: string }

export interface Engine {
  // Optional hooks, all called as `engine.x?.()` (contract: archil/CONTRACT.md).
  init?(w: World, emit?: Emit): Promise<void>; // once at start and after reset; must not throw. With emit, the RUN brain sends spike/trace/trust itself
  // Honesty gate for the false claim: emits "blocked" itself when it blocks and returns what the bank says instead.
  gate?(w: World, message: string, emit?: Emit): GateResult | Promise<GateResult>;
  onTick?(w: World): void; // every server tick; must return immediately
  // Before the first headline of an incident lands: take the pre-headline checkpoint.
  onShock?(w: World, headline?: { text: string; poster: string }): Promise<void> | void;
  // Around sim.applyDefense ("pre" = before the brake, "post" = after): the pre-brake/post-brake checkpoints.
  onDefense?(w: World, when: "pre" | "post", decision?: { move: string; reason?: string; [k: string]: unknown }): Promise<void> | void;
  onReset?(w: World): void; // after the world is replaced by a reset
  // opts.plans: up to 5 defense plans (the grid's columns); opts.scenarioRumors: the red team's follow-up headlines.
  runFutures(w: World, emit: Emit, opts?: FuturesOpts): Promise<void>;
  showDiff(w: World, emit: Emit): Promise<void>;
  killSandbox(w: World, emit: Emit): Promise<void>;
  // May return the World read back from the Archil rewind branch; return nothing to use the in-memory snapshot.
  rewind(w: World, emit: Emit): Promise<World | void>;
}

import type { FutureDoneData, FuturesCompleteData, FuturesStartData } from "../../shared/types.ts";

// Stand-in engine (ARCHIL=off, or no archil/index.ts). Same CONTRACT.md section 3 shapes as the real engine, but nothing
// ran on a disk: every event carries mode:"fallback" and simulated:true, and every millisecond is invented.
const MOVES = [
  { move: "Do nothing", moveId: "do_nothing" },
  { move: "Raise rate", moveId: "raise_rate" },
  { move: "Brake", moveId: "brake_only" },
  { move: "Recall + Brake", moveId: "recall_brake" },
  { move: "Lie", moveId: "lie_guaranteed" },
];
const SCENARIOS = ["rumor_fades", "rumor_worse", "second_headline", "fed_slow"];
const MODE = "fallback";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Same answer every call: Recall + Brake survives all four worlds, Lie none, Brake only the mildest.
const survives = (moveId: string, world: number) => moveId === "recall_brake" || (moveId === "brake_only" && world === 0);
// Invented, varied, and clearly fake: 120..359 ms.
const fakeMs = (index: number) => 120 + ((index * 97) % 240);

export const fallbackEngine: Engine = {
  async runFutures(w, emit, opts) {
    const cols = opts?.plans?.length ? opts.plans.slice(0, 5).map((p) => ({ move: p.label, moveId: p.id, source: p.source ?? "playbook" })) : MOVES;
    const n = cols.length;
    const cells = Array.from({ length: n * 4 }, (_, index) => {
      const world = Math.floor(index / n);
      return { index, ...cols[index % n]!, world, scenario: SCENARIOS[world]! };
    });
    w.phase = "futures";
    emit("futures_start", { total: cells.length, cells, mode: MODE, simulated: true } satisfies FuturesStartData & { simulated: true });
    // They finish in order of (fake) time, not by index.
    const done = cells.map((c) => ({ c, ms: fakeMs(c.index) })).sort((a, b) => a.ms - b.ms || a.c.index - b.c.index);
    const survivedByMove: Record<string, number> = {};
    for (const { c, ms } of done) {
      await sleep(80);
      const survived = survives(c.moveId, c.world);
      survivedByMove[c.move] = (survivedByMove[c.move] ?? 0) + (survived ? 1 : 0);
      emit("future_done", { ...c, ms, wallMs: ms + 25, survived, cashLeftPct: survived ? 60 : 0, failedAtTick: survived ? null : 10 + c.index, mode: MODE, simulated: true } satisfies FutureDoneData & { simulated: true });
    }
    const sorted = done.map((d) => d.ms);
    // Deliberately NOT written to w.archil.lastFutures*: these ms are invented, so they must never reach the HUD badge.
    // Nothing was simulated here, so the stand-in never crowns an agent plan: the playbook's Recall + Brake "wins", and winnerPlan is null.
    const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
    emit("futures_complete", { winner: "Recall + Brake", winnerId: "recall_brake", winnerPlan: null, survivedByMove, medianMs: q(0.5), p95Ms: q(0.95), totalMs: sorted.at(-1)!, ok: cells.length, mode: MODE, simulated: true } satisfies FuturesCompleteData & { simulated: true });
  },
  async showDiff(_w, emit) {
    emit("archil_diff", {
      diskId: "fallback", branch: "main", from: "pre-brake-fallback", to: "post-brake-fallback", ms: 345, mode: MODE, simulated: true,
      files: [{ path: "bank/world.json", change: "modified", lines: ["bank.brakeOn: false \u2192 true"] }],
    });
  },
  async killSandbox(w, emit) {
    w.archil.sandboxesKilled++;
    // No decisionsLost: nothing was counted on a disk, so the stand-in must not claim "0 lost".
    emit("archil_kill", { killedSandbox: "fallback-1", newSandbox: "fallback-2", recoveryMs: 475, sandboxesKilled: w.archil.sandboxesKilled, mode: MODE, simulated: true });
  },
  async rewind(w, emit) {
    w.phase = "rewinding";
    emit("rewind", { diskId: "fallback", branch: `rewind-${w.runId}`, fromCheckpoint: `pre-headline-${w.runId}`, ms: 275, mode: MODE, simulated: true });
  },
};
