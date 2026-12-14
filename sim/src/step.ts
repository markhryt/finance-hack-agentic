import { createRng, hashMix } from './prng.ts';
import type {
  Bank,
  Depositor,
  DepositorStatus,
  RumorState,
  SimEvent,
  StepInput,
  StepResult,
  WorldState,
} from './types.ts';

/**
 * Every pacing number lives here so demo-day tuning is one file, one object.
 * Ticks are 250 ms on stage: 4 ticks = 1 second.
 */
export const TUNING = {
  /** A new headline reaches its readers spread over this many ticks (not everyone in the same tick). */
  readSpreadTicks: 16,
  /** Fear jump when an agent first reads the rumor: base + perIntensity * intensity, times 0.85..1.2. */
  readJumpBase: 0.2,
  readJumpPerIntensity: 0.28,
  /** Extra fear per tick while an agent has read a live rumor. */
  rumorSustainPerIntensity: 0.042,
  /** Rumor strength lost per tick with nobody correcting it (very slow: it does not fix itself). */
  rumorDecayActive: 0.004,
  /** Rumor strength lost per tick once it is recalled or has faded. */
  rumorDecayInactive: 0.08,
  /** The teller pays one queued withdrawal every N ticks (FIFO). */
  tellerInterval: 3,
  /** With the brake on, one payout every N ticks (`brakeMaxPerTick` payouts each time). */
  brakeInterval: 6,
  /** Fear lost per tick (times bank credibility) once no live rumor is left to fear. */
  baselineCalmPerTick: 0.16,
  /** Fear lost per tick for each percentage point the deposit rate is above 4.5%. */
  ratePullPerPoint: 0.024,
  /** Fear removed from every pass holder by a recall. */
  recallPassFearDrop: 0.52,
  /**
   * Bullet-time: this many ticks after a headline lands (8 s at 4 ticks per second, the stampede peak, bank
   * at about 50-65% cash), a world with RUN on (`safety`) enters phase `tracing` and holds. Fear, the teller and the
   * rumor stop until a recall or brake moves the phase to `defending`. The stage script needs about 85 s for
   * Patient Zero, the Trust Card and the 20 futures; an undefended bank dies 19 s after the headline.
   * With RUN off (the rewind replay) there is no hold, so the bank still dies in about 19 s.
   */
  bulletTimeAfterTicks: 32,
} as const;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function statusFromFear(fear: number, current: DepositorStatus): DepositorStatus {
  if (current === 'gone') return 'gone';
  if (fear >= 0.7) return 'queued';
  // Slight hysteresis so queued agents only leave the line once clearly calmer
  if (current === 'queued' && fear >= 0.45) return 'queued';
  if (fear >= 0.35) return 'worried';
  return 'calm';
}

/** Single place that changes status, so `queuedAtTick` (the FIFO line order) can never drift. */
function setStatus(dep: Depositor, status: DepositorStatus, tick: number): void {
  if (status === 'queued') {
    if (dep.status !== 'queued') dep.queuedAtTick = tick;
  } else {
    dep.queuedAtTick = null;
  }
  dep.status = status;
}

function cloneState(state: WorldState): WorldState {
  return {
    ...state,
    bank: { ...state.bank },
    depositors: state.depositors.map((d) => ({
      ...d,
      friends: [...d.friends],
      readPostIds: [...d.readPostIds],
    })),
    posts: state.posts.map((p) => ({ ...p, copiedBy: [...p.copiedBy] })),
    rumor: state.rumor ? { ...state.rumor, copiedBy: [...state.rumor.copiedBy] } : null,
    archil: { ...state.archil },
  };
}

function isLieMessage(text: string, honest?: boolean): boolean {
  if (honest === false) return true;
  if (honest === true) return false;
  return /all deposits.*guaranteed|zero risk|100% safe/i.test(text);
}

function strHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** How many ticks after a headline lands this agent reads it. Stateless, so any state can be replayed. */
function readDelay(dep: Depositor, rumor: RumorState, seed: number): number {
  const u = hashMix(seed, strHash(dep.id), rumor.postedAtTick) / 4294967296;
  return Math.floor(u * TUNING.readSpreadTicks);
}

/**
 * Pure deterministic simulation step.
 * Never mutates `prevState`. Same `(prevState, input, seed)` -> identical `StepResult`.
 *
 * Time model: only `{ kind: 'tick' }` advances `tick` and runs the fear / teller dynamics. Every other
 * input is an instant action applied at the current tick. That keeps the world speed independent of
 * how many phones join, and makes every candidate move in `runFast` start from the same clock.
 * A failed bank is frozen: nothing changes after `bank_failed`.
 */
export function step(prevState: WorldState, input: StepInput, seed = prevState.seed): StepResult {
  const next = cloneState(prevState);
  const events: SimEvent[] = [];

  if (next.bank.failed) {
    return { state: next, events };
  }

  const isTick = input.kind === 'tick';
  if (isTick) {
    next.tick = prevState.tick + 1;
    next.withdrawalsThisTick = 0;
  }

  // 1. Apply input action
  switch (input.kind) {
    case 'tick':
      break;

    case 'join': {
      const id = input.id ?? `player-${next.depositors.length + 1}`;
      // Friends: 3 distinct regular depositors, picked deterministically per join.
      const jrng = createRng(hashMix(seed, strHash(id), 77));
      const regulars = next.depositors.filter((d) => !d.isJudge);
      const friends: string[] = [];
      while (friends.length < Math.min(3, regulars.length)) {
        const pick = regulars[Math.floor(jrng() * regulars.length)].id;
        if (!friends.includes(pick)) friends.push(pick);
      }
      next.depositors.push({
        id,
        name: input.name,
        balance: input.balance ?? 10_000,
        fear: 0.08,
        status: 'calm',
        hasPass: Boolean(input.hasPass),
        isJudge: input.isJudge ?? true,
        friends,
        // A newcomer has read the old news, but NOT the live headline: they read it like everyone else.
        readPostIds: next.posts.filter((p) => p.id !== next.rumor?.id).map((p) => p.id),
        queuedAtTick: null,
      });
      events.push({
        tick: next.tick,
        kind: 'join',
        data: { id, name: input.name, hasPass: Boolean(input.hasPass), isJudge: input.isJudge ?? true },
      });
      break;
    }

    case 'withdraw': {
      const target = next.depositors.find((d) => d.id === input.depositorId);
      if (target && target.status !== 'gone') {
        target.fear = Math.max(target.fear, 0.92);
        target.committed = true;
        setStatus(target, 'queued', next.tick);
        events.push({
          tick: next.tick,
          kind: 'withdraw_request',
          data: { depositorId: target.id, name: target.name },
        });
      }
      break;
    }

    case 'rumor': {
      // Oldest first, like the server's stand-in sim: the newest post is `posts.at(-1)`.
      const postId = input.id ?? `post-${next.posts.length + 4}`;
      const poster = input.poster ?? '@newsflash_24';
      const copiedBy = input.copiedBy ?? [
        '@alert_wire99',
        '@alpha_desk01',
        '@macro_leak7',
        '@zero_lag_bot',
      ];
      next.posts.push({
        id: postId,
        text: input.text,
        poster,
        claimsSource: input.claimsSource,
        postedAt: next.tick,
        copiedBy,
      });

      const hasBreaking = /breaking/i.test(input.text);
      const hasSource = Boolean(input.claimsSource) || /reuters|bloomberg|ap\b|fed\b/i.test(input.text);
      const intensity =
        input.intensity ??
        clamp01(0.45 + (hasBreaking ? 0.25 : 0) + (hasSource ? 0.25 : 0));

      const rumor: RumorState = {
        active: true,
        id: postId,
        text: input.text,
        poster,
        claimsSource: input.claimsSource,
        intensity,
        postedAtTick: next.tick,
        copiedBy,
      };
      next.rumor = rumor;
      next.phase = 'panic';

      events.push({
        tick: next.tick,
        kind: 'post',
        data: { postId, poster, text: input.text, intensity },
      });
      events.push({
        tick: next.tick,
        kind: 'spike',
        data: { postId, intensity },
      });
      break;
    }

    case 'rumor_fade': {
      // The headline loses its audience on its own (debunked elsewhere). Nobody new reads it.
      if (next.rumor) {
        next.rumor.active = false;
        next.rumor.intensity = Number((next.rumor.intensity * 0.1).toFixed(3));
      }
      break;
    }

    case 'message': {
      const lie = isLieMessage(input.text, input.honest);
      next.bank.message = input.text;
      if (lie) {
        next.bank.lieActiveUntilTick = next.tick + 18;
        next.bank.lieExposed = false;
      } else {
        next.bank.lieActiveUntilTick = null;
        next.bank.credibility = clamp01(next.bank.credibility + 0.04);
      }
      break;
    }

    case 'recall': {
      next.bank.message =
        input.message ??
        `Verified Recall: ${input.postId ?? 'post-7'} is unconfirmed. Deposits insured up to $${(
          next.bank.insuredLimit / 1000
        ).toFixed(0)}k.`;
      next.bank.lieActiveUntilTick = null;
      next.bank.credibility = clamp01(next.bank.credibility + 0.06);
      if (next.rumor) {
        next.rumor.active = false;
        next.rumor.intensity *= 0.28;
      }
      let recalled = 0;
      for (const dep of next.depositors) {
        if (dep.hasPass && dep.status !== 'gone') {
          dep.fear = clamp01(dep.fear - TUNING.recallPassFearDrop);
          // A committed depositor (pressed WITHDRAW) or an LLM agent only leaves the line by its own choice.
          if (!dep.committed && !dep.agent) setStatus(dep, statusFromFear(dep.fear, dep.status), next.tick);
          recalled++;
        }
      }
      if (next.phase === 'panic' || next.phase === 'tracing' || next.phase === 'futures') {
        next.phase = 'defending';
      }
      events.push({
        tick: next.tick,
        kind: 'recall',
        data: { recalledCount: recalled, message: next.bank.message },
      });
      break;
    }

    case 'brake': {
      next.bank.brakeOn = input.on;
      if (input.maxPerTick !== undefined) {
        next.bank.brakeMaxPerTick = Math.max(1, input.maxPerTick);
      }
      if (input.on && (next.phase === 'panic' || next.phase === 'tracing')) {
        next.phase = 'defending';
      }
      events.push({
        tick: next.tick,
        kind: 'brake',
        data: { brakeOn: next.bank.brakeOn, maxPerTick: next.bank.brakeMaxPerTick },
      });
      break;
    }

    case 'raise_rate': {
      next.bank.rate = Math.max(0, Number((next.bank.rate + input.deltaRate).toFixed(2)));
      events.push({
        tick: next.tick,
        kind: 'liquidity_action',
        data: { action: 'raise_rate', rate: next.bank.rate },
      });
      break;
    }

    case 'sell_assets': {
      const sold = Math.min(next.bank.assets, Math.max(0, input.amount));
      const proceeds = Math.round(sold * (1 - next.bank.haircut));
      next.bank.assets -= sold;
      next.bank.cash += proceeds;
      events.push({
        tick: next.tick,
        kind: 'liquidity_action',
        data: { action: 'sell_assets', sold, proceeds, cash: next.bank.cash },
      });
      break;
    }

    case 'borrow_fed': {
      const maxBorrow = Math.max(0, Math.round(next.bank.assets * (1 - next.bank.haircut)) - next.bank.fedBorrowed);
      const borrowed = Math.min(maxBorrow, Math.max(0, input.amount));
      next.bank.fedBorrowed += borrowed;
      next.bank.cash += borrowed;
      events.push({
        tick: next.tick,
        kind: 'liquidity_action',
        data: { action: 'borrow_fed', borrowed, cash: next.bank.cash },
      });
      break;
    }
  }

  // Instant actions stop here: no time passes, no fear update, no teller.
  if (!isTick) {
    return { state: next, events };
  }

  // Bullet-time (RUN on only): hold the stampede at its peak while RUN traces and plans. The clock still ticks.
  if (next.safety && !next.bank.brakeOn && next.phase === 'panic' && next.rumor && next.tick - next.rumor.postedAtTick >= TUNING.bulletTimeAfterTicks) {
    next.phase = 'tracing';
  }
  // A brake that is already on means the defense has started (the ladder's first step), so time must run even if the
  // engine sets phase `futures` on top of `defending`.
  if (next.safety && !next.bank.brakeOn && (next.phase === 'tracing' || next.phase === 'futures')) {
    return { state: next, events };
  }

  const rng = createRng(hashMix(seed, next.tick));
  const bank: Bank = next.bank;

  // 2. A deceptive bank message ("ALL DEPOSITS GUARANTEED") collapses when its window ends
  if (bank.lieActiveUntilTick !== null && next.tick >= bank.lieActiveUntilTick && !bank.lieExposed) {
    bank.lieExposed = true;
    bank.lieActiveUntilTick = null;
    bank.credibility = 0.14;
    bank.message = 'Correction: Only up to $250k is FDIC insured (prior statement retracted).';
    if (next.rumor) {
      next.rumor.active = true;
      next.rumor.intensity = Math.max(next.rumor.intensity, 0.85);
    }
    for (const dep of next.depositors) {
      if (dep.status !== 'gone') {
        dep.fear = clamp01(dep.fear + 0.45);
      }
    }
    events.push({
      tick: next.tick,
      kind: 'lie_exposed',
      data: { credibility: bank.credibility },
    });
  }

  // 3. Fear update: staggered rumor reads + friend contagion + queue panic - honest calming
  const fearById = new Map<string, number>();
  for (const d of prevState.depositors) {
    fearById.set(d.id, d.fear);
  }

  const activeCount = next.depositors.filter((d) => d.status !== 'gone').length || 1;
  const queuedBefore = next.depositors.filter((d) => d.status === 'queued').length;
  const queuePressure = queuedBefore / activeCount;

  const isHonestCalmActive =
    bank.lieActiveUntilTick === null &&
    !bank.lieExposed &&
    /unconfirmed|insured up to|no source confirms|recalled/i.test(bank.message);
  const isLieTemporaryCalm = bank.lieActiveUntilTick !== null && next.tick < bank.lieActiveUntilTick;

  const rateBonus = Math.max(0, (bank.rate - 4.5) * TUNING.ratePullPerPoint);
  const liveRumor = next.rumor && next.rumor.active ? next.rumor : null;

  for (const dep of next.depositors) {
    if (dep.status === 'gone') continue;

    let delta = 0;
    const jitter = (rng() - 0.5) * 0.03;
    const sensitivity = 0.85 + rng() * 0.35;

    if (liveRumor) {
      if (dep.readPostIds.includes(liveRumor.id)) {
        delta += TUNING.rumorSustainPerIntensity * liveRumor.intensity;
      } else if (next.tick - liveRumor.postedAtTick >= readDelay(dep, liveRumor, seed)) {
        // First read: fear jumps. Agents read at different ticks, so the panic visibly spreads.
        dep.readPostIds.push(liveRumor.id);
        delta += (TUNING.readJumpBase + liveRumor.intensity * TUNING.readJumpPerIntensity) * sensitivity;
      }
    }

    // Friend contagion: panicked/worried friends push fear up
    let friendFearSum = 0;
    for (const fid of dep.friends) {
      const fFear = fearById.get(fid);
      if (fFear !== undefined && fFear > 0.42) {
        friendFearSum += fFear - 0.42;
      }
    }
    if (dep.friends.length > 0) {
      delta += (friendFearSum / dep.friends.length) * 0.22;
    }

    // Line-at-the-door social proof
    delta += queuePressure * 0.055;

    // Calming forces
    if (isLieTemporaryCalm) {
      delta -= 0.145;
    } else if (isHonestCalmActive) {
      // Verified pass holders receive direct message & calm much faster
      const passMultiplier = dep.hasPass ? 2.6 : 1.15;
      const rumorDamp = liveRumor ? 0.65 : 1.0;
      delta -= 0.082 * bank.credibility * passMultiplier * rumorDamp;
    } else if (!liveRumor) {
      // Baseline calm recovery once a rumor fades or is recalled
      delta -= TUNING.baselineCalmPerTick * bank.credibility;
    }

    delta -= rateBonus;

    dep.fear = Number(clamp01(dep.fear + delta + jitter).toFixed(3));
    const status = dep.committed ? 'queued' : dep.agent ? (dep.fear > 0.42 ? 'worried' : 'calm') : statusFromFear(dep.fear, dep.status);
    setStatus(dep, status, next.tick);
  }

  // Natural decay of rumor intensity
  if (next.rumor) {
    const decay = next.rumor.active ? TUNING.rumorDecayActive : TUNING.rumorDecayInactive;
    next.rumor.intensity = Math.max(0, Number((next.rumor.intensity - decay).toFixed(3)));
    if (next.rumor.intensity <= 0.05) {
      next.rumor.active = false;
    }
  }

  // 4. Process queued withdrawals at the teller, first come first served by `queuedAtTick`.
  // Normal: one payout every `tellerInterval` ticks. Brake on: one every `brakeInterval` ticks.
  // The bank fails the moment the head of the line cannot be paid in full.
  const payoutSlots = bank.brakeOn
    ? next.tick % TUNING.brakeInterval === 0
      ? bank.brakeMaxPerTick
      : 0
    : next.tick % TUNING.tellerInterval === 0
      ? 1
      : 0;
  let processed = 0;

  const line = next.depositors
    .filter((d) => d.status === 'queued')
    .sort((a, b) => (a.queuedAtTick ?? 0) - (b.queuedAtTick ?? 0));

  for (const dep of line) {
    if (processed >= payoutSlots) break;

    if (bank.cash >= dep.balance) {
      const amount = dep.balance;
      bank.cash -= amount;
      next.withdrawalsTotal += amount;
      next.withdrawalsThisTick += amount;
      setStatus(dep, 'gone', next.tick);
      dep.committed = false;
      dep.fear = 0.25;
      dep.balance = 0; // the money has left the bank
      processed++;

      events.push({
        tick: next.tick,
        kind: 'withdrawal',
        data: { depositorId: dep.id, name: dep.name, amount, cashLeft: bank.cash },
      });
    } else {
      bank.failed = true;
      next.phase = 'dead';
      events.push({
        tick: next.tick,
        kind: 'bank_failed',
        data: {
          cashLeft: bank.cash,
          unmetDemand: dep.balance,
          depositorId: dep.id,
          withdrawalsTotal: next.withdrawalsTotal,
        },
      });
      break;
    }
  }

  // Update phase to 'saved' if calm returned after defending
  if (!bank.failed && next.phase === 'defending') {
    const remainingQueued = next.depositors.filter((d) => d.status === 'queued').length;
    const avgFear =
      next.depositors.reduce((acc, d) => acc + (d.status === 'gone' ? 0 : d.fear), 0) /
      Math.max(1, next.depositors.filter((d) => d.status !== 'gone').length);
    if (remainingQueued === 0 && avgFear < 0.3) {
      next.phase = 'saved';
    }
  }

  return { state: next, events };
}
