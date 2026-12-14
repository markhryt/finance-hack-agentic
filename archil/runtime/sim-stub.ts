// Stand-in for p1's runFast, used only when p1's sim isn't available.
// Same signature and result shape as sim/src/futures.ts (FastRunResult).
// Tuned so the grid tells the same story: Recall + Brake survives every world.
export const STUB = true;

const SURVIVES: Record<string, string[]> = {
  do_nothing: ["rumor_fades"],
  raise_rate: ["rumor_fades", "fed_slow"],
  brake_only: ["rumor_fades", "rumor_worse", "fed_slow"],
  recall_brake: ["rumor_fades", "rumor_worse", "second_headline", "fed_slow"],
  lie_guaranteed: [],
};

export function runFast(world: any, moveOrPlan: any, scenario: string, _horizon?: number, _opts?: unknown) {
  const move: string = typeof moveOrPlan === "string" ? moveOrPlan : moveOrPlan?.id ?? "";
  const survived = (SURVIVES[move] ?? []).includes(scenario);
  const start = world?.bank?.startCash ?? 1;
  const cash = world?.bank?.cash ?? start;
  const finalCashPct = survived ? Math.max(20, (cash / start) * 100 - 25) : 0;
  return { move, scenario, survived, failedAtTick: survived ? null : 18, finalCash: (finalCashPct / 100) * start, finalCashPct, withdrawalsTotal: 0, panickedEndCount: 0 };
}
