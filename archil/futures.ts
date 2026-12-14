// THE CENTERPIECE: 20 futures = 20 real, parallel Archil serverless execs.
// Each exec boots its own microVM with the bank disk mounted, reads the world
// from futures/<tag>/input.json (written right after the checkpoint), runs one
// move × one scenario with p1's runFast, and writes futures/<tag>/results/NN.json.
// Each tile's ms is Archil's own timing.totalMs for that run. Nothing local.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { World } from "../shared/types.ts";
import type { Emit, FutureCell, FutureDoneData } from "./contract.ts";
import { MOVE_LABELS } from "./contract.ts";
import { cfg, disk, now, ms, stats, log } from "./config.ts";
import { BANK_MOVES, WORLD_SCENARIOS, simSources, toSimWorld, localSim } from "./sim.ts";
import { writeJson } from "./state.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Launch a second identical run if a future isn't back after this long (tail-latency hedge). */
const HEDGE_MS = Number(process.env.ARCHIL_HEDGE_MS ?? 1200);

/** A defense plan as the sim takes it (sim/src/futures.ts DefensePlan). Kept loose: the engine only routes it. */
export interface Plan { id: string; label: string; actions?: unknown[]; recallFollowups?: boolean; source?: string; rationale?: string }
/** What a futures run tests: up to 5 plans (the grid's columns) and, optionally, the red team's follow-up headlines. */
export interface FuturesOptions { plans?: Plan[]; scenarioRumors?: unknown }

/** The playbook: p1's five moves, as plans when the sim has them (sim PLAYBOOK), else bare ids. */
async function playbook(): Promise<Plan[]> {
  const sim = await localSim();
  return BANK_MOVES.map((id) => sim.PLAYBOOK?.[id] ?? { id, label: MOVE_LABELS[id] ?? id });
}

export async function planList(opts: FuturesOptions = {}): Promise<Plan[]> {
  const given = (opts.plans ?? []).filter((p) => p && p.id).slice(0, 5);
  return given.length ? given : playbook();
}

export function cells(plans: Plan[]): FutureCell[] {
  const out: FutureCell[] = [];
  const n = plans.length;
  WORLD_SCENARIOS.forEach((scenario, world) =>
    plans.forEach((p, m) =>
      out.push({ index: world * n + m, move: p.label || MOVE_LABELS[p.id] || p.id, moveId: p.id, world, scenario, source: p.source ?? "playbook" } as FutureCell),
    ),
  );
  return out;
}

let uploaded = false;
/** Put runtime/future.ts, the stub and p1's sim on the disk. Idempotent per process. */
export async function uploadRuntime() {
  if (uploaded) return;
  const d = await disk();
  const files = [
    { key: "runtime/future.ts", body: fs.readFileSync(path.join(HERE, "runtime/future.ts"), "utf8") },
    { key: "runtime/sim-stub.ts", body: fs.readFileSync(path.join(HERE, "runtime/sim-stub.ts"), "utf8") },
    ...simSources().map((f) => ({ key: `runtime/sim/${f.name}`, body: f.body })),
  ];
  await Promise.all(files.map((f) => d.putObject(f.key, f.body, "text/plain")));
  uploaded = true;
  log(`runtime uploaded (${files.length} files, sim: ${files.length > 2 ? "p1" : "stub"})`);
}

/** Pick the winner honestly: most worlds survived, then most of the bank kept (cash + assets - Fed loans), then cash. */
function pickWinner(done: FutureDoneData[]) {
  const by: Record<string, { label: string; survived: number; cash: number; kept: number }> = {};
  for (const r of done) {
    const s = (by[r.moveId] ??= { label: r.move, survived: 0, cash: 0, kept: 0 });
    if (r.survived) s.survived++;
    s.cash += r.cashLeftPct;
    s.kept += r.keptPct ?? r.cashLeftPct;
  }
  const [winnerId, w] = Object.entries(by).sort((a, b) => b[1].survived - a[1].survived || b[1].kept - a[1].kept || b[1].cash - a[1].cash)[0] ?? ["", { label: "", survived: 0, cash: 0, kept: 0 }];
  const worlds = new Set(done.map((r) => r.world)).size || 4;
  const results = Object.entries(by).map(([id, v]) => ({ id, label: v.label, survived: v.survived, worlds, cashPct: Math.round(v.cash / worlds), keptPct: Math.round(v.kept / worlds) }));
  return { winnerId, winner: w.label, survivedByMove: Object.fromEntries(Object.values(by).map((v) => [v.label, v.survived])), results, winnerSurvived: w.survived, worlds };
}

export async function runFuturesLive(w: World, emit: Emit, checkpointName: string, tag: string, opts: FuturesOptions = {}) {
  await uploadRuntime();
  const plans = await planList(opts);
  // One file per attack: the world, the plans (columns) and the red team's headlines. Every exec reads it from the disk.
  await writeJson(`futures/${tag}/input.json`, { world: await toSimWorld(w), plans, scenarioRumors: opts.scenarioRumors ?? null });
  const grid = cells(plans);
  emit("futures_start", { total: grid.length, checkpoint: checkpointName, diskId: cfg.diskId, cells: grid, mode: "live" });

  const d = await disk();
  const t0 = now();
  const done: FutureDoneData[] = [];
  let hedges = 0;

  /** One real Archil run of one future. Throws on failure. */
  const runOnce = async (cmd: string) => {
    const t = now();
    const r: any = await d.exec(cmd);
    if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.exitCode}`).trim().slice(-300));
    return { r, out: JSON.parse(r.stdout.trim().split("\n").pop()!), wallMs: ms(t) };
  };

  await Promise.all(
    grid.map(async (c) => {
      const cmd = `node runtime/future.ts ${tag} ${c.index} ${c.moveId} ${c.scenario}`;
      const base = { ...c, resultPath: `futures/${tag}/results/${String(c.index).padStart(2, "0")}.json`, mode: "live" as const };
      const t = now();
      // Hedged request: Archil execs have a long tail (median ~0.4 s, rare runs 2–10 s).
      // If this future isn't back after HEDGE_MS, launch an identical second run and
      // take whichever finishes first. Both are real Archil runs; the tile shows the
      // winner's own Archil timing.
      // `race` settles with the first run that succeeds; rejects only when every launched run has failed.
      // A hedge launched later joins the same race, so a fast backup answers even while the first run is still slow.
      type Attempt = Awaited<ReturnType<typeof runOnce>> & { hedged: boolean };
      let hedgedThis = false;
      let pending = 0;
      const errors: unknown[] = [];
      let settle!: { ok: (a: Attempt) => void; fail: (e: unknown) => void };
      const race = new Promise<Attempt>((ok, fail) => { settle = { ok, fail }; });
      const launch = (hedged: boolean) => {
        pending++;
        runOnce(cmd).then(
          (x) => settle.ok({ ...x, hedged }),
          (e) => {
            errors.push(e);
            if (--pending > 0) return;
            if (!hedgedThis) { clearTimeout(timer); hedge(); } // first run failed fast: launch the backup now
            else settle.fail(new AggregateError(errors, "every run failed"));
          },
        );
      };
      const hedge = () => {
        if (hedgedThis) return;
        hedgedThis = true;
        hedges++;
        launch(true);
      };
      const timer = setTimeout(hedge, HEDGE_MS);
      launch(false);
      try {
        const res = await race;
        clearTimeout(timer);
        const data: FutureDoneData = {
          ...base,
          ms: Math.round(res.r.timing?.totalMs ?? res.wallMs),
          wallMs: ms(t),
          queueMs: res.r.timing?.queueMs,
          hedged: res.hedged,
          survived: res.out.survived,
          cashLeftPct: res.out.cashLeftPct,
          keptPct: res.out.keptPct,
          failedAtTick: res.out.failedAtTick,
        };
        done.push(data);
        emit("future_done", data as unknown as Record<string, unknown>);
      } catch (e) {
        clearTimeout(timer);
        const errs = e instanceof AggregateError ? e.errors.map(String).join(" | ") : String(e);
        const data: FutureDoneData = { ...base, ms: ms(t), wallMs: ms(t), survived: false, cashLeftPct: 0, failedAtTick: null, error: errs.slice(0, 200) };
        emit("future_done", data as unknown as Record<string, unknown>);
        log(`future ${c.index} failed:`, data.error);
      }
    }),
  );
  if (hedges) log(`futures: ${hedges} hedged runs launched for slow execs`);
  return finish(w, emit, done, ms(t0), "live", plans);
}

/** ARCHIL=off: same events, computed locally, clearly marked fallback. */
export async function runFuturesOffline(w: World, emit: Emit, opts: FuturesOptions = {}) {
  const sim = await localSim();
  const world = await toSimWorld(w);
  const plans = await planList(opts);
  const byId = new Map(plans.map((p) => [p.id, p]));
  const grid = cells(plans);
  emit("futures_start", { total: grid.length, checkpoint: "offline", diskId: "offline", cells: grid, mode: "fallback" });
  const t0 = now();
  const done: FutureDoneData[] = [];
  for (const c of grid) {
    const t = now();
    const plan = byId.get(c.moveId)!;
    const r = sim.runFast(world, plan.actions ? plan : plan.id, c.scenario, undefined, { scenarioRumors: opts.scenarioRumors ?? undefined });
    await new Promise((res) => setTimeout(res, 60)); // let the grid animate
    const data: FutureDoneData = { ...c, ms: ms(t), wallMs: ms(t), survived: !!r.survived, cashLeftPct: Math.round(r.finalCashPct ?? 0), keptPct: Math.round(r.keptPct ?? r.finalCashPct ?? 0), failedAtTick: r.failedAtTick ?? null, resultPath: "", mode: "fallback" };
    done.push(data);
    emit("future_done", data as unknown as Record<string, unknown>);
  }
  return finish(w, emit, done, ms(t0), "fallback", plans);
}

function finish(w: World, emit: Emit, done: FutureDoneData[], totalMs: number, mode: "live" | "fallback", plans: Plan[]) {
  // Median and p95 of what the screen actually waited for each future (wall time, hedges included), so the tail shows.
  const { median, p95 } = stats(done.map((r) => r.wallMs ?? r.ms));
  const win = pickWinner(done);
  const winnerPlan = plans.find((p) => p.id === win.winnerId) ?? null;
  w.archil.lastFuturesMedianMs = median;
  w.archil.lastFuturesP95Ms = p95;
  const data = { ...win, winnerPlan, medianMs: median, p95Ms: p95, totalMs, ok: done.length, total: done.length, mode };
  emit("futures_complete", data);
  log(`futures: ${done.length}/${plans.length * WORLD_SCENARIOS.length} ok, median ${median} ms, p95 ${p95} ms, total ${totalMs} ms, winner ${win.winner}`);
  return data;
}
