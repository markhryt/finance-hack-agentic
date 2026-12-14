// The demo beats: shock, operator handlers, rewind, reset, withdraw.
import type { Event, OpMsg, ServerMsg, World } from "../../shared/types.ts";
import { BACKUP_HEADLINE, FALSE_CLAIM, INIT_TIMEOUT_MS, MAX_HEADLINE_CHARS, MAX_HEADLINE_WORDS } from "./config.ts";
import { engine, sim } from "./load.ts";
import { clean, clampWords, clearBeatQueue, enqueueBeat, logErr, safe, soft } from "./util.ts";
import { clients, emit, freshWorld, send, state, type Client } from "./state.ts";
import { HONEST_REWRITE, blockedPayload, fireHeadline, postPayload, recallPayload, spikePayload } from "./derive.ts";
import { addTestCustomers, headlineAllowed, noteHeadline, onWorldReplaced } from "./players.ts";
import { handleAutoplay } from "./autoplay.ts";
import { moderate } from "./moderation.ts";
import { startIncident } from "./ladder.ts";
import { recordRecall } from "./ladder-end.ts";
import { defenseApplied, headlineLanded, resetCopycats } from "./copycats.ts";
import { agentsInPlay, decision, futuresOptions, refusedStatement, resetAgents } from "./agents.ts";
import { defenseRound, resetDepositorAgents, seatAgents, signCurrentStatement } from "./door.ts";

const DEFAULT_SEED = 1; // Reset with no seed always lands on the same world, so a rehearsal and the stage run match

// Bumped whenever Reset or Rewind replaces the world. A beat that started in an earlier epoch must not touch the new world.
let epoch = 0;

// The engine's emit for one beat: events from a beat whose world has since been replaced are dropped.
const liveEmit = (ep: number) => (kind: Event["kind"], data?: Record<string, unknown>) => { if (ep === epoch) emit(kind, data); };

// A beat that did nothing on purpose; the operator sees it as failed with this text.
class Refused extends Error {}

// Beat acknowledgements go to operator clients only (emit() would reach screens too).
type BeatAck = Extract<ServerMsg, { t: "beat" }>;
const ackListeners = new Set<(m: BeatAck) => void>();
/** Hear every beat acknowledgement (auto-play waits on these). Returns the unsubscribe function. A throwing listener never breaks a beat. */
export function onBeatAck(fn: (m: BeatAck) => void): () => void {
  ackListeners.add(fn);
  return () => { ackListeners.delete(fn); };
}

/** Hear every beat dropped because the same beat was already queued or running (auto-play must not wait for an ack that will not come). */
const droppedListeners = new Set<(name: string) => void>();
export function onBeatDropped(fn: (name: string) => void): () => void {
  droppedListeners.add(fn);
  return () => { droppedListeners.delete(fn); };
}
const beatDropped = (name: string) => {
  for (const l of droppedListeners) { try { l(name); } catch (e) { logErr("beat dropped listener")(e); } }
};

// Queue a beat (see enqueueBeat); a beat dropped as a duplicate is announced to onBeatDropped listeners only, never to the operator.
function guarded<M>(label: string, fn: (m: M) => Promise<void> | void) {
  return (m: M) => {
    if (!enqueueBeat(label, () => fn(m))) beatDropped(label);
  };
}

/** Send a beat acknowledgement to operator clients only (and to onBeatAck listeners). */
export function ackOps(m: BeatAck) {
  for (const fn of ackListeners) { try { fn(m); } catch (e) { logErr("beat ack listener")(e); } }
  for (const c of clients) if (c.role === "op") send(c, m);
}

function tracked<M>(name: OpMsg["t"], fn: (m: M) => Promise<void> | void) {
  return async (m: M) => {
    const t0 = Date.now();
    ackOps({ t: "beat", name, status: "running" });
    try {
      await fn(m);
      ackOps({ t: "beat", name, status: "done", ms: Date.now() - t0 });
    } catch (e) {
      if (e instanceof Refused) console.warn(`[server] ${name} ignored: ${e.message}`); else logErr(name)(e);
      ackOps({ t: "beat", name, status: "failed", ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) });
    }
  };
}

// Beats that run outside the queue (kill must work while another beat runs): still dropped when the same one is already running.
// Reset forgets them (a beat that never settles must not block the new world); the token keeps an abandoned beat from releasing a newer one.
const unqueuedRunning = new Map<string, symbol>();
function once<M>(name: string, fn: (m: M) => Promise<void> | void) {
  return async (m: M) => {
    if (unqueuedRunning.has(name)) { beatDropped(name); return; }
    const token = Symbol(name);
    unqueuedRunning.set(name, token);
    try { await fn(m); } finally { if (unqueuedRunning.get(name) === token) unqueuedRunning.delete(name); }
  };
}

export function resetWorld(newSeed?: number) {
  epoch++;
  clearBeatQueue();
  unqueuedRunning.clear();
  state.seed = Number.isFinite(newSeed) ? Number(newSeed) : DEFAULT_SEED;
  state.world = freshWorld(state.seed, state.world.archil); // keep disk/branch/checkpoint telemetry; counters restart
  state.preHeadline = null; // re-arms the Headline
  state.lastHeadline = { text: BACKUP_HEADLINE, poster: "@newsflash_24" };
  resetAgents();
  resetDepositorAgents();
  resetCopycats();
  seatAgents(state.world);
  onWorldReplaced("reset");
  engine.onReset?.(state.world);
  soft("engine.init", engine.init?.(state.world, liveEmit(epoch)), INIT_TIMEOUT_MS).catch(logErr("engine.init"));
}

const bankFailed = () => state.world.bank.failed || state.world.phase === "dead";

export async function shock(text: string, poster: string) {
  if (bankFailed()) throw new Refused("the bank has already failed");
  if (state.preHeadline) throw new Refused("a Headline is already live: Reset to arm a new one");
  const ep = epoch;
  // First (and only) headline of an incident: snapshot for Rewind and let Archil checkpoint BEFORE the lie lands. The lock is taken before any await.
  state.preHeadline = structuredClone(state.world);
  state.lastHeadline = { text, poster };
  await soft("engine.onShock", engine.onShock?.(state.world, { text, poster }));
  if (ep !== epoch) throw new Refused("world changed"); // reset or rewind while we waited
  sim.injectHeadline(state.world, text, poster);
  resetCopycats(); // a new headline: the red team writes a new attack for it
  headlineLanded();
  emit("post", postPayload(state.world, text, poster));
  emit("spike", spikePayload(state.world));
  fireHeadline({ text, poster, world: state.world });
}

const opHandlers: { [K in OpMsg["t"]]: (m: Extract<OpMsg, { t: K }>) => Promise<void> | void } = {
  shock: safe("shock", tracked("shock", (m: Extract<OpMsg, { t: "shock" }>) => shock(clean(m.text, MAX_HEADLINE_CHARS) || BACKUP_HEADLINE, "@newsflash_24"))),
  run_futures: guarded("run_futures", tracked("run_futures", async () => {
    const ep = epoch;
    // The defense agent's plans and the red team's headlines, if they are ready (bounded wait; else the playbook).
    // With no live incident there is nothing to wait for, so the futures start at once, exactly as before.
    if (!agentsInPlay()) return engine.runFutures(state.world, liveEmit(ep));
    const opts = await futuresOptions();
    if (ep !== epoch) throw new Refused("world changed");
    return engine.runFutures(state.world, liveEmit(ep), opts);
  })),
  trigger_blocked: guarded("trigger_blocked", tracked("trigger_blocked", async () => {
    const ep = epoch;
    const w = state.world;
    const live = liveEmit(ep);
    let gateBlocked = false; // a gate that emitted its own "blocked" and then threw or timed out has already told the screen
    // The statement the Honesty Gate refused from the defense agent, when there is one; else the classic false claim.
    const refused = refusedStatement();
    const claim = refused?.text ?? FALSE_CLAIM;
    const source = refused ? `defense agent plan "${refused.label}"` : "playbook: the Lie move";
    const gated = await soft("engine.gate", engine.gate?.(w, claim, (k, d) => { if (k === "blocked") gateBlocked = true; live(k, k === "blocked" ? { ...d, source } : d); }));
    if (ep !== epoch) throw new Refused("world changed");
    if (!gated && !gateBlocked) emit("blocked", refused ? { claim, draft: claim, reason: refused.reason, rewritten: refused.rewrite, rule: refused.rule, source } : blockedPayload()); // no gate (or it failed): the server's own event
    w.bank.message = gated?.rewrite ?? (refused?.rewrite || HONEST_REWRITE);
  })),
  // Queued with the other Archil beats so clicks stay in order (p2's contract asks for this).
  apply_defense: guarded("apply_defense", tracked("apply_defense", async () => {
    if (!state.preHeadline) throw new Refused("no live Headline to defend against");
    if (!state.world.safety) throw new Refused("RUN is off");
    const ep = epoch;
    const w = state.world;
    await soft("engine.onDefense(pre)", engine.onDefense?.(w, "pre"));
    if (ep !== epoch) throw new Refused("world changed"); // reset or rewind while the checkpoint was being taken
    // Apply exactly what won the futures (agent plan or playbook move). Without a measured winner: the playbook default.
    const d = decision();
    const applyPlan = (sim as { applyPlan?: (w: World, p: unknown) => void }).applyPlan;
    const plan = d?.plan && applyPlan ? d.plan : null;
    if (plan) applyPlan!(w, plan); else sim.applyDefense(w);
    const recalled = !plan || plan.actions.some((a) => a.kind === "recall");
    if (recalled) emit("recall", recallPayload(w));
    emit("brake", { on: w.bank.brakeOn });
    if (plan) emit("defense", { move: plan.label, source: plan.source ?? "playbook", actions: plan.actions, reason: d!.reason });
    if (recalled) recordRecall(w); // ladder step 4, before the post-brake checkpoint so the disk holds it
    defenseApplied(plan ? plan.recallFollowups === true : true); // copycats that land from now on get recalled (or not)
    signCurrentStatement(w); // Verified Pass: the statement is signed, rides onto the disk, and agents can verify it
    defenseRound(); // LLM depositors still at the bank look again
    await soft("engine.onDefense(post)", engine.onDefense?.(w, "post", plan
      ? { move: plan.label, reason: d!.reason, source: plan.source ?? "playbook", actions: plan.actions }
      : { move: "Recall + Brake", reason: d?.reason ?? "no futures result: playbook default" }));
  })),
  show_diff: guarded("show_diff", tracked("show_diff", () => {
    const ep = epoch;
    return engine.showDiff(state.world, liveEmit(ep));
  })),
  // Not queued: the kill must work even while another beat is still running.
  kill_sandbox: safe("kill_sandbox", once("kill_sandbox", tracked("kill_sandbox", () => {
    const ep = epoch;
    return engine.killSandbox(state.world, liveEmit(ep));
  }))),
  rewind: guarded("rewind", tracked("rewind", async (m: Extract<OpMsg, { t: "rewind" }>) => {
    const snapshot = state.preHeadline;
    if (!snapshot) throw new Refused("no snapshot: no Headline has landed since the last Reset");
    const ep = epoch;
    const old = state.world;
    let loaded: World | void = undefined; // a real engine may hand back the World it read from the Archil branch
    try { loaded = await engine.rewind(old, liveEmit(ep)); } catch (e) { logErr("engine.rewind")(e); }
    if (ep !== epoch) throw new Refused("world changed"); // reset while the branch was being read
    const restored = structuredClone(loaded ?? snapshot); // the in-memory snapshot is only the fallback, and stays for the next Rewind
    restored.archil = old.archil; // telemetry (kills, checkpoints) survives the rewind
    restored.tick = Math.max(restored.tick, old.tick); // the screen's ticker must never go backwards
    restored.safety = m.safetyOn === true;
    epoch++;
    state.world = restored;
    resetAgents(); // the replay has no bodyguard (RUN off) or starts a fresh incident (RUN on)
    resetDepositorAgents();
    onWorldReplaced("rewind");
    startIncident(restored); // clears any ladder the restored world carried and restarts the Headline clock
    sim.injectHeadline(restored, state.lastHeadline.text, state.lastHeadline.poster);
    headlineLanded(); // the same copycats land at the same times; with RUN off nobody recalls them
    emit("post", postPayload(restored, state.lastHeadline.text, state.lastHeadline.poster)); // replay: the ticker slams again
    emit("spike", spikePayload(restored));
  })),
  reset: safe("reset", tracked("reset", (m: Extract<OpMsg, { t: "reset" }>) => resetWorld(m.seed))),
  autoplay: safe("autoplay", handleAutoplay),
  add_test_customers: safe("add_test_customers", addTestCustomers),
};

export function handleOp(m: OpMsg) {
  if (typeof m.t !== "string" || !Object.hasOwn(opHandlers, m.t)) return;
  (opHandlers[m.t] as (m: OpMsg) => unknown)(m);
}

// A phone sent a Headline (join and withdraw live in players.ts / below; phone.ts only dispatches).
export function phoneHeadline(c: Client, rawText: unknown) {
  const now = Date.now();
  if (!headlineAllowed(c, now)) return;
  if (state.preHeadline) { send(c, { t: "notice", text: "A story is already spreading. Watch the screen." }); return; }
  const typed = clampWords(clean(rawText, MAX_HEADLINE_CHARS), MAX_HEADLINE_WORDS);
  if (!typed) return;
  if (bankFailed()) { send(c, { t: "notice", text: "The bank has already failed." }); return; } // refused here, so the cooldown is not spent
  noteHeadline(c, now);
  const checked = moderate(typed, "headline");
  const text = checked.ok ? checked.text : BACKUP_HEADLINE; // a rejected Headline is swapped for the backup and the run still starts
  shock(text, c.name ?? "anonymous").catch((e) => { if (!(e instanceof Refused)) logErr("phone headline")(e); });
}

// A phone pressed WITHDRAW. The Customer's Depositor joins the back of the line through the sim's own withdraw input and is paid
// first come, first served, Brake or no Brake: the sim sets the pace and tick.ts emits the withdrawal when it pays. Nothing is paid here.
export function phoneWithdraw(c: Client) {
  const { world } = state;
  const d = world.depositors.find((x) => x.id === c.depId);
  if (!d || d.status === "gone" || world.bank.failed || d.balance <= 0 || world.bank.cash <= 0) return;
  sim.withdraw?.(world, d.id);
}
