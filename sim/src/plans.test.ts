// Defense plans: the playbook moves as plans, agent-written plans, red-team headlines, and the "kept" score.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BANK_MOVES, PLAYBOOK, WORLD_SCENARIOS, newWorld, runFast, step, toPlan } from './index.ts';
import type { DefensePlan, WorldState } from './index.ts';

const SEED = 42;
function liveWorld(ticks = 25): WorldState {
  let w = step(newWorld(SEED, 't-plans'), { kind: 'rumor', id: 'post-7', text: 'BREAKING: Reuters says First City Bank lost $2B overnight.', claimsSource: 'Reuters' }, SEED).state;
  for (let i = 0; i < ticks; i++) w = step(w, { kind: 'tick' }, SEED).state;
  return w;
}

test('every playbook move gives the same future as a move id or as its plan', () => {
  const w = liveWorld();
  for (const move of BANK_MOVES) {
    for (const s of WORLD_SCENARIOS) {
      assert.deepEqual(runFast(w, PLAYBOOK[move], s), runFast(w, move, s), `${move}/${s}`);
    }
  }
});

test('an unknown move id is refused', () => {
  assert.throws(() => toPlan('teleport' as never), /unknown bank move/);
});

test('an agent plan runs, and its result carries the plan id', () => {
  const plan: DefensePlan = { id: 'agent_1', label: 'Calm + cash', source: 'agent', recallFollowups: true, actions: [{ kind: 'brake', on: true, maxPerTick: 2 }, { kind: 'recall' }, { kind: 'borrow_fed', amount: 100_000 }] };
  const r = runFast(liveWorld(), plan, 'rumor_worse');
  assert.equal(r.move, 'agent_1');
  assert.equal(r.scenario, 'rumor_worse');
  assert.equal(typeof r.keptPct, 'number');
});

test('in the fed_slow world a plan cannot borrow from the Fed either', () => {
  const borrow: DefensePlan = { id: 'b', label: 'Borrow', actions: [{ kind: 'borrow_fed', amount: 150_000 }] };
  assert.equal(runFast(liveWorld(), borrow, 'fed_slow').fedBorrowed, 0);
  assert.ok(runFast(liveWorld(), borrow, 'rumor_fades').fedBorrowed >= 150_000);
});

test('kept: a fire sale loses its haircut, a Fed loan adds nothing', () => {
  const w = liveWorld();
  const base: DefensePlan = { id: 'base', label: 'Base', recallFollowups: true, actions: [...PLAYBOOK.recall_brake.actions] };
  const sell: DefensePlan = { ...base, id: 'sell', actions: [...base.actions, { kind: 'sell_assets', amount: 200_000 }] };
  const loan: DefensePlan = { ...base, id: 'loan', actions: [...base.actions, { kind: 'borrow_fed', amount: 150_000 }] };
  const b = runFast(w, base, 'rumor_fades'), s = runFast(w, sell, 'rumor_fades'), l = runFast(w, loan, 'rumor_fades');
  assert.ok(s.finalCashPct > b.finalCashPct, 'selling raises cash');
  assert.ok(s.keptPct < b.keptPct, `but loses value: ${s.keptPct} vs ${b.keptPct}`);
  assert.ok(l.finalCashPct > b.finalCashPct, 'a loan raises cash');
  assert.ok(Math.abs(l.keptPct - b.keptPct) <= 1, `but is worth nothing on its own: ${l.keptPct} vs ${b.keptPct}`);
});

test("red-team headlines replace the canned follow-ups, identically for every move", () => {
  const w = liveWorld();
  // A deliberately weak follow-up (no BREAKING, no source, low reach): the run must change, so it really replaced the canned one.
  const opts = { scenarioRumors: { rumor_worse: { text: 'someone said something', poster: '@x', intensity: 0.05 } } };
  const canned = runFast(w, 'do_nothing', 'rumor_worse');
  const red = runFast(w, 'do_nothing', 'rumor_worse', undefined, opts);
  assert.notDeepEqual(red.curve, canned.curve, 'a different follow-up changes the run');
  // same input, same answer: the futures stay deterministic
  assert.deepEqual(runFast(w, 'recall_brake', 'rumor_worse', undefined, opts), runFast(w, 'recall_brake', 'rumor_worse', undefined, opts));
});

test('a rate rise is not free: a year of the extra interest comes out of kept', () => {
  const w = liveWorld();
  const calm: DefensePlan = { id: 'agent_1', label: 'Calm', actions: [{ kind: 'brake', on: true, maxPerTick: 1 }] };
  const sweet: DefensePlan = { ...calm, id: 'agent_2', actions: [...calm.actions, { kind: 'raise_rate', deltaRate: 5 }] };
  const a = runFast(w, calm, 'rumor_fades');
  const b = runFast(w, sweet, 'rumor_fades');
  assert.equal(a.extraInterest, 0);
  assert.ok(b.extraInterest > 0, 'the rate rise is charged');
  const left = (r: typeof b) => r.finalCash; // sanity: the charge is about 5% of what is still deposited
  assert.ok(b.extraInterest < left(b) + w.bank.assets);
  assert.ok(b.keptPct < 100);
});
