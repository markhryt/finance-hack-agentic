/**
 * The four-function API the server loads (`server/src/index.ts` imports `sim/index.ts`):
 *
 *   newWorld(seed)  tick(world)  injectHeadline(world, text, poster)  applyDefense(world)
 *
 * They change the world in place, which is what the server expects. Under the hood each one is one call to
 * the pure `step` in `src/step.ts`. Use `step` directly (from `./src/index.ts`) when you want a pure function.
 *
 * Extras: `join`, `withdraw`, `drainEvents` (the sim's own events since the last drain, with exact
 * withdrawal amounts), and everything from `./src/index.ts` (`runFast`, `runAllFutures`, `TUNING`, ...).
 */
import { newWorld as makeWorld, planActionInput, step } from './src/index.ts';
import type { DefensePlan, SimEvent, StepInput, WorldState } from './src/index.ts';

export * from './src/index.ts';

const MAX_BUFFERED_EVENTS = 500;
let buffered: SimEvent[] = [];

/** Run one sim step and write the result back into `world`. Returns the events it produced. */
export function applyInPlace(world: WorldState, input: StepInput): SimEvent[] {
  const { state, events } = step(world, input);
  Object.assign(world, state);
  buffered.push(...events);
  if (buffered.length > MAX_BUFFERED_EVENTS) buffered = buffered.slice(-MAX_BUFFERED_EVENTS);
  return events;
}

/** The sim's events since the last call (withdrawals with exact amounts, `join`, `lie_exposed`, ...). */
export function drainEvents(): SimEvent[] {
  const out = buffered;
  buffered = [];
  return out;
}

export function newWorld(seed = 42): WorldState {
  buffered = [];
  return makeWorld(seed, `run-${seed}`);
}

/** Call every 250 ms. The only call that moves time forward. */
export function tick(world: WorldState): void {
  applyInPlace(world, { kind: 'tick' });
}

/** A fake headline lands. Every agent reads it over the next ~16 ticks. */
export function injectHeadline(world: WorldState, text: string, poster = '@newsflash_24'): void {
  applyInPlace(world, { kind: 'rumor', text, poster });
}

/**
 * RUN's defense: brake on, then a verified recall that calms pass holders.
 * With RUN off (`world.safety === false`, the rewind replay) it does nothing, so the bank dies.
 */
export function applyDefense(world: WorldState): void {
  if (!world.safety) return;
  applyInPlace(world, { kind: 'brake', on: true, maxPerTick: 1 });
  applyInPlace(world, { kind: 'recall', postId: world.rumor?.id });
}

/**
 * Apply a defense plan to the live world: the winner of the futures, whoever wrote it (playbook or agent).
 * Same actions, in the same order, as `runFast` applied in every future. With RUN off it does nothing.
 */
export function applyPlan(world: WorldState, plan: DefensePlan): void {
  if (!world.safety) return;
  for (const a of plan.actions) applyInPlace(world, planActionInput(world, a));
}

/** A phone joined: add its agent to the street. */
export function join(
  world: WorldState,
  who: { id: string; name: string; hasPass?: boolean; isJudge?: boolean; balance?: number }
): void {
  applyInPlace(world, { kind: 'join', ...who });
}

/** A phone pressed WITHDRAW: its agent joins the back of the line and stays until paid. */
export function withdraw(world: WorldState, depositorId: string): void {
  applyInPlace(world, { kind: 'withdraw', depositorId });
}
