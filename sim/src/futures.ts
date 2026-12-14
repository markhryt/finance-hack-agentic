import { step } from './step.ts';
import type { BankMove, FastRunResult, StepInput, WorldScenario, WorldState } from './types.ts';

export const BANK_MOVES: BankMove[] = [
  'do_nothing',
  'raise_rate',
  'brake_only',
  'recall_brake',
  'lie_guaranteed',
];

export const WORLD_SCENARIOS: WorldScenario[] = [
  'rumor_fades',
  'rumor_worse',
  'second_headline',
  'fed_slow',
];

/** Long enough for a slow death (brake only) to finish, so "survived" means calm, not "not dead yet". */
export const DEFAULT_HORIZON_TICKS = 220;

/** A settled run has at most this many agents still waiting in line. */
const SETTLED_MAX_QUEUE = 2;

/** The one-time Fed discount-window loan, available to every move except in the `fed_slow` world. */
const FED_LOAN = 140_000;
const FED_LOAN_WHEN_CASH_BELOW = 0.4;

/** RUN-style recall of each new fake headline, two ticks after it appears (part of `recall_brake`). */
const RECALL_REACTION_TICKS = 2;

/**
 * Deterministic fast-forward simulation of a candidate bank move against a world scenario.
 * Designed for Person 2 to execute inside 20 parallel Archil sandboxes / disk.exec calls.
 *
 * Fairness rule: a scenario does exactly the same thing to every move. The move is the only difference.
 *   - rumor_fades:     the headline loses its audience at tick 4.
 *   - rumor_worse:     one stronger follow-up headline at tick 12.
 *   - second_headline: two more fake headlines, at ticks 10 and 24.
 *   - fed_slow:        no Fed loan arrives. In the other three worlds, every move gets a one-time
 *                      $140k loan the first time cash drops below 40% of its starting level.
 * The one behaviour that belongs to a move itself: `recall_brake` means "brake now, recall now, and
 * keep recalling every new fake headline within 2 ticks". The other moves never recall anything.
 *
 * `curve` is bank cash as a percent of starting cash at every tick, for drawing each mini-bank.
 * This file and `step.ts` use no Node APIs, so they can be bundled into a sandbox script.
 *
 * Every move is applied with instant actions (no time passes), so all moves start on the same tick.
 */
/** One action a defense plan can take. A subset of `StepInput`: only things a bank can do, all instant. */
export type PlanAction =
  | { kind: 'brake'; on: boolean; maxPerTick?: number }
  | { kind: 'recall'; message?: string }
  | { kind: 'raise_rate'; deltaRate: number }
  | { kind: 'message'; text: string; honest?: boolean }
  | { kind: 'borrow_fed'; amount: number }
  | { kind: 'sell_assets'; amount: number };

/**
 * A candidate defense: a list of instant actions, plus whether RUN keeps recalling each new fake headline
 * (within 2 ticks) for the rest of the run. The five playbook moves are plans too (`PLAYBOOK`), and the
 * defense agent writes new ones in the same shape.
 */
export interface DefensePlan {
  id: string;
  label: string;
  actions: PlanAction[];
  recallFollowups?: boolean;
  source?: 'playbook' | 'agent';
  rationale?: string;
}

/** A follow-up fake headline a scenario injects. The red-team agent can supply these instead of the canned ones. */
export interface ScenarioRumor {
  text: string;
  poster: string;
  claimsSource?: string;
  intensity?: number;
}

export interface FutureOptions {
  /** Replace the canned follow-up headlines: `rumor_worse` lands at tick 12, `second_headline` at ticks 10 and 24. */
  scenarioRumors?: { rumor_worse?: ScenarioRumor; second_headline?: ScenarioRumor[] };
}

const RECALL_MESSAGE =
  'Verified Recall: Post #7 is unconfirmed by Reuters. Insured up to $250k; withdrawal brake active.';

/** The five hand-written moves, as plans. `runFast(w, 'recall_brake', s)` and `runFast(w, PLAYBOOK.recall_brake, s)` are the same run. */
export const PLAYBOOK: Record<BankMove, DefensePlan> = {
  do_nothing: { id: 'do_nothing', label: 'Do nothing', actions: [], source: 'playbook' },
  raise_rate: {
    id: 'raise_rate',
    label: 'Raise rate',
    source: 'playbook',
    actions: [
      { kind: 'raise_rate', deltaRate: 3.5 },
      { kind: 'message', text: 'First City Bank raises deposit rate to 8.0%. Normal operations continue.', honest: true },
    ],
  },
  brake_only: { id: 'brake_only', label: 'Brake', source: 'playbook', actions: [{ kind: 'brake', on: true, maxPerTick: 1 }] },
  recall_brake: {
    id: 'recall_brake',
    label: 'Recall + Brake',
    source: 'playbook',
    recallFollowups: true,
    actions: [
      { kind: 'brake', on: true, maxPerTick: 1 },
      { kind: 'recall', message: RECALL_MESSAGE },
    ],
  },
  lie_guaranteed: {
    id: 'lie_guaranteed',
    label: 'Lie',
    source: 'playbook',
    actions: [{ kind: 'message', text: 'ALL DEPOSITS GUARANTEED! ZERO RISK AT FIRST CITY BANK!', honest: false }],
  },
};

/** A move id or a plan, as a plan. Unknown ids throw. */
export function toPlan(move: BankMove | DefensePlan): DefensePlan {
  if (typeof move !== 'string') return move;
  const plan = PLAYBOOK[move];
  if (!plan) throw new Error(`unknown bank move "${move}"`);
  return plan;
}

/** Turn one plan action into the sim input that does it (`recall` targets the live rumor). */
export function planActionInput(state: WorldState, a: PlanAction): StepInput {
  if (a.kind === 'recall') return { kind: 'recall', postId: state.rumor?.id ?? 'post-7', message: a.message };
  return a;
}

const CANNED_WORSE: ScenarioRumor = {
  text: 'BREAKING: Unconfirmed wire claims Fed emergency inspection underway at First City Bank.',
  poster: '@alpha_desk01',
  claimsSource: 'Fed',
  intensity: 0.9,
};
const CANNED_SECOND: ScenarioRumor = {
  text: 'BREAKING: Bloomberg terminal rumor claims First City Bank wire transfers halted.',
  poster: '@zero_lag_bot',
  claimsSource: 'Bloomberg',
  intensity: 0.95,
};

/**
 * Deterministic fast-forward simulation of a candidate bank move against a world scenario.
 * Designed for Person 2 to execute inside 20 parallel Archil sandboxes / disk.exec calls.
 *
 * Fairness rule: a scenario does exactly the same thing to every move. The move is the only difference.
 *   - rumor_fades:     the headline loses its audience at tick 4.
 *   - rumor_worse:     one stronger follow-up headline at tick 12.
 *   - second_headline: two more fake headlines, at ticks 10 and 24.
 *   - fed_slow:        no Fed loan arrives. In the other three worlds, every move gets a one-time
 *                      $140k loan the first time cash drops below 40% of its starting level.
 * The one behaviour that belongs to a move itself: a plan with `recallFollowups` (the playbook's
 * `recall_brake`) keeps recalling every new fake headline within 2 ticks. Other plans never recall again.
 *
 * `move` is a playbook id or any `DefensePlan` (the defense agent's own). `opts.scenarioRumors` swaps the
 * canned follow-up headlines for others (the red-team agent's), identically for every move.
 *
 * `curve` is bank cash as a percent of starting cash at every tick, for drawing each mini-bank.
 * This file and `step.ts` use no Node APIs, so they can be bundled into a sandbox script.
 *
 * Every move is applied with instant actions (no time passes), so all moves start on the same tick.
 */
export function runFast(
  initialWorld: WorldState,
  move: BankMove | DefensePlan,
  scenario: WorldScenario,
  horizonTicks = DEFAULT_HORIZON_TICKS,
  opts: FutureOptions = {}
): FastRunResult {
  const plan = toPlan(move);
  // Futures play in real time with no bullet-time hold, whatever phase the live world was in when RUN forked them.
  // Otherwise a `do_nothing` future forked from a held (`tracing`) world would stand still and look like it survived.
  let state: WorldState = initialWorld.safety ? { ...initialWorld, safety: false } : initialWorld;
  const seed = state.seed;
  const worse = opts.scenarioRumors?.rumor_worse ?? CANNED_WORSE;
  const seconds = opts.scenarioRumors?.second_headline?.length ? opts.scenarioRumors.second_headline : [CANNED_SECOND];

  // If the headline has not landed yet, land it now.
  if (!state.rumor) {
    state = step(
      state,
      {
        kind: 'rumor',
        id: 'post-7',
        text: 'BREAKING: Reuters says First City Bank lost $2B overnight, withdrawals frozen tomorrow.',
        poster: '@newsflash_24',
        claimsSource: 'Reuters',
      },
      seed
    ).state;
  }

  // What the bank is worth before the plan: cash + other assets - Fed loans. A fire sale loses its haircut, a loan nets
  // to zero (it must be repaid), and every payout shrinks it. `keptPct` at the end is the share of this still there.
  const worth = (s: WorldState) => s.bank.cash + s.bank.assets - s.bank.fedBorrowed;
  const worthBefore = worth(state) || 1;
  // A rate rise is a promise to pay more interest. The 55-second horizon never sees that bill, so charge it up front:
  // one year of the extra interest on the deposits still at the bank at the end. Without this, raising the rate is free.
  const rateBefore = state.bank.rate;
  const rateCost = (s: WorldState) =>
    (Math.max(0, s.bank.rate - rateBefore) / 100) *
    s.depositors.filter((d) => d.status !== 'gone').reduce((a, d) => a + d.balance, 0);

  // Apply the candidate plan (instant: no clock movement)
  // In the fed_slow world the Fed is not lending yet: a plan's own borrow_fed gets nothing there either.
  for (const a of plan.actions) {
    if (scenario === 'fed_slow' && a.kind === 'borrow_fed') continue;
    state = step(state, planActionInput(state, a), seed).state;
  }

  const startTick = state.tick;
  const pct = (): number => Number(((state.bank.cash / state.bank.startCash) * 100).toFixed(1));
  const curve: number[] = [pct()];
  let failedAtTick: number | null = state.bank.failed ? state.tick : null;
  let fedLoanUsed = false;
  let lastSeenRumorId = state.rumor?.id ?? null;
  let recallDueTick: number | null = null;

  for (let t = 0; t < horizonTicks && !state.bank.failed; t++) {
    // World scenario: identical for every move
    if (scenario === 'rumor_fades' && t === 4) {
      state = step(state, { kind: 'rumor_fade' }, seed).state;
    }

    if (scenario === 'rumor_worse' && t === 12) {
      state = step(
        state,
        {
          kind: 'rumor',
          id: 'post-worse',
          text: worse.text,
          poster: worse.poster,
          claimsSource: worse.claimsSource,
          intensity: worse.intensity ?? 0.9,
        },
        seed
      ).state;
    }

    if (scenario === 'second_headline' && (t === 10 || t === 24)) {
      const r = seconds[t === 10 ? 0 : Math.min(1, seconds.length - 1)]!;
      state = step(
        state,
        {
          kind: 'rumor',
          id: `post-2nd-${t}`,
          text: r.text,
          poster: r.poster,
          claimsSource: r.claimsSource,
          intensity: r.intensity ?? 0.95,
        },
        seed
      ).state;
    }

    // Fed lender of last resort: same offer to every move, except in the fed_slow world
    if (
      scenario !== 'fed_slow' &&
      !fedLoanUsed &&
      state.bank.cash < state.bank.startCash * FED_LOAN_WHEN_CASH_BELOW
    ) {
      state = step(state, { kind: 'borrow_fed', amount: FED_LOAN }, seed).state;
      fedLoanUsed = true;
    }

    // recallFollowups only (playbook recall_brake): RUN keeps recalling each new fake headline
    if (plan.recallFollowups) {
      if (state.rumor && state.rumor.id !== lastSeenRumorId) {
        lastSeenRumorId = state.rumor.id;
        recallDueTick = state.tick + RECALL_REACTION_TICKS;
      }
      if (recallDueTick !== null && state.tick >= recallDueTick) {
        state = step(state, { kind: 'recall', postId: state.rumor?.id ?? 'post-followup' }, seed).state;
        recallDueTick = null;
      }
    }

    state = step(state, { kind: 'tick' }, seed).state;
    curve.push(pct());
  }

  if (state.bank.failed) {
    failedAtTick = state.tick;
  }

  const finalCashPct = Math.round((state.bank.cash / state.bank.startCash) * 100);
  const extraInterest = Math.round(rateCost(state));
  const keptPct = Math.round(((worth(state) - extraInterest) / worthBefore) * 100);
  const panickedEndCount = state.depositors.filter(
    (d) => d.status === 'queued' || (d.status !== 'gone' && d.fear >= 0.7)
  ).length;
  const inLine = state.depositors.filter((d) => d.status === 'queued').length;
  const settled = !state.bank.failed && inLine <= SETTLED_MAX_QUEUE;

  return {
    move: plan.id,
    scenario,
    survived: settled,
    failedAtTick,
    finalCash: state.bank.cash,
    cashLeft: state.bank.cash,
    ticks: state.tick - startTick,
    curve,
    finalCashPct,
    keptPct,
    extraInterest,
    withdrawalsTotal: state.withdrawalsTotal,
    fedBorrowed: state.bank.fedBorrowed,
    panickedEndCount,
    settled,
  };
}

export function runAllFutures(world: WorldState, horizonTicks = DEFAULT_HORIZON_TICKS): FastRunResult[] {
  const results: FastRunResult[] = [];
  for (const move of BANK_MOVES) {
    for (const scenario of WORLD_SCENARIOS) {
      results.push(runFast(world, move, scenario, horizonTicks));
    }
  }
  return results;
}
