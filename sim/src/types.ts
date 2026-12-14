export type DepositorStatus = 'calm' | 'worried' | 'queued' | 'gone';

export interface Depositor {
  id: string;
  name: string;
  balance: number;
  fear: number; // 0..1
  status: DepositorStatus;
  hasPass: boolean;
  isJudge: boolean;
  friends: string[];
  readPostIds: string[];
  /** Tick the agent joined the withdrawal line (null when not queued). The teller pays FIFO by this. */
  queuedAtTick: number | null;
  /** True once the agent's owner pressed WITHDRAW. A committed agent stays in line until paid, however calm. */
  committed?: boolean;
  /**
   * True for an LLM depositor agent (server/src/door.ts): its fear still moves (and shows), but only its own
   * `withdraw` call puts it in line. The fear formula never queues it.
   */
  agent?: boolean;
}

export interface Post {
  id: string;
  text: string;
  poster: string;
  claimsSource?: string;
  postedAt: number;
  copiedBy: string[];
}

export interface RumorState {
  active: boolean;
  id: string;
  text: string;
  poster: string;
  claimsSource?: string;
  intensity: number; // 0..1
  postedAtTick: number;
  copiedBy: string[];
}

export interface Bank {
  cash: number;
  startCash: number;
  assets: number;
  haircut: number; // 0..1 discount on forced asset sale
  fedBorrowed: number;
  rate: number; // annual % e.g. 4.5
  insuredLimit: number;
  message: string;
  credibility: number; // 0..1
  brakeOn: boolean;
  brakeMaxPerTick: number;
  failed: boolean;
  lieActiveUntilTick: number | null;
  lieExposed: boolean;
}

export interface ArchilTelemetry {
  mode: 'live' | 'fallback';
  diskId: string;
  branch: string;
  lastCheckpoint: string;
  sandboxesKilled: number;
  decisionsLost: number;
  lastFuturesMedianMs?: number;
  lastFuturesP95Ms?: number;
}

export type WorldPhase =
  | 'idle'
  | 'panic'
  | 'tracing'
  | 'futures'
  | 'defending'
  | 'saved'
  | 'rewinding'
  | 'dead';

export interface WorldState {
  tick: number;
  seed: number;
  runId: string;
  phase: WorldPhase;
  safety: boolean;
  bank: Bank;
  depositors: Depositor[];
  posts: Post[];
  rumor: RumorState | null;
  archil: ArchilTelemetry;
  withdrawalsTotal: number;
  withdrawalsThisTick: number;
}

/**
 * Only `{ kind: 'tick' }` advances the clock and runs the fear / teller dynamics.
 * Every other input is an instant action: it changes state and emits events but does not move time.
 */
export type StepInput =
  | { kind: 'tick' }
  | { kind: 'rumor_fade' }
  | {
      kind: 'rumor';
      id?: string;
      text: string;
      poster?: string;
      claimsSource?: string;
      intensity?: number;
      copiedBy?: string[];
    }
  | {
      kind: 'join';
      id?: string;
      name: string;
      balance?: number;
      hasPass?: boolean;
      isJudge?: boolean;
    }
  | { kind: 'withdraw'; depositorId: string }
  | {
      kind: 'message';
      text: string;
      honest?: boolean;
      credibilityPenaltyIfLie?: number;
    }
  | {
      kind: 'recall';
      postId?: string;
      message?: string;
    }
  | {
      kind: 'brake';
      on: boolean;
      maxPerTick?: number;
    }
  | { kind: 'raise_rate'; deltaRate: number }
  | { kind: 'sell_assets'; amount: number }
  | { kind: 'borrow_fed'; amount: number };

export type SimEventKind =
  | 'withdrawal'
  | 'post'
  | 'spike'
  | 'recall'
  | 'brake'
  | 'bank_failed'
  | 'join'
  | 'withdraw_request'
  | 'lie_exposed'
  | 'liquidity_action';

export type World = WorldState;

export interface SimEvent {
  tick: number;
  kind: SimEventKind;
  data: Record<string, unknown>;
}

export interface StepResult {
  state: WorldState;
  events: SimEvent[];
}

export type BankMove =
  | 'do_nothing'
  | 'raise_rate'
  | 'brake_only'
  | 'recall_brake'
  | 'lie_guaranteed';

export type WorldScenario =
  | 'rumor_fades'
  | 'rumor_worse'
  | 'second_headline'
  | 'fed_slow';

export interface FastRunResult {
  /** The playbook move id, or the plan's id. */
  move: BankMove | (string & {});
  scenario: WorldScenario;
  /** Bank still open AND calm at the horizon (`!failed && settled`). A slow death is not survival. */
  survived: boolean;
  failedAtTick: number | null;
  finalCash: number;
  finalCashPct: number;
  /** Cash + other assets - Fed loans at the end, as a percent of the same before the move. Fire sales and payouts lower it; loans don't raise it. */
  keptPct: number;
  /** One year of extra interest the plan's rate rise promises on the deposits left (already taken out of keptPct). */
  extraInterest: number;
  withdrawalsTotal: number;
  /** Same as `finalCash`: cash left in the bank at the end of the run. */
  cashLeft: number;
  /** Ticks this future simulated (it stops early if the bank fails). */
  ticks: number;
  /** Bank cash as a percent of starting cash, one point per tick from tick 0 (length ticks + 1). Draws the mini-bank. */
  curve: number[];
  /** Fed loan this run took (0 in the fed_slow world, where no loan is offered). */
  fedBorrowed: number;
  /** Agents still queued or at fear >= 0.7 when the run ended. */
  panickedEndCount: number;
  /** True when the run ended calm: at most 2 agents still in line. */
  settled: boolean;
}
