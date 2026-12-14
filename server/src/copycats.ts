// Copycats: the red team's follow-up headlines land on the LIVE feed, not only inside the futures.
//
// The research behind the pitch says the stampede comes from amplification: one lie, then copycats piling on. The
// futures already face the red team's headlines. With COPYCATS=on, the live street faces them too: each one is
// posted a few seconds apart, the crowd reads it, and the depositor agents take another look.
//
// RUN on: once the defense is applied with "keep recalling" (the playbook does, most agent plans do), each new
// copycat is recalled 0.5 s after it lands, the same rule the futures apply. RUN off (the rewind replay): the same
// copycats land at the same times after the headline, with nobody to recall them.
//
// Off by default: it changes the demo's pacing, so the operator opts in.
import type { ScenarioRumor } from "../../sim/src/futures.ts";
import { sim } from "./load.ts";
import { emit, state } from "./state.ts";

/** "9000,16000" → [9000, 16000]. Unset, empty or junk → the default (an empty string is not "land at 0 ms"). */
export const parseDelays = (raw: string | undefined, dflt: number[]) => {
  const v = (raw ?? "").split(",").map((x) => x.trim()).filter(Boolean).map(Number).filter((n) => Number.isFinite(n) && n >= 0);
  return v.length ? v : dflt;
};
export const copycatsEnabled = () => process.env.COPYCATS === "on";
/** When each copycat lands, in ms after the headline (one per red-team headline, in order). */
const DELAYS = () => parseDelays(process.env.COPYCAT_DELAYS_MS, [9_000, 16_000]);
const RECALL_AFTER_MS = 500;

type ApplyInput = (w: unknown, input: Record<string, unknown>) => void;
const applyInput = () => (sim as { applyInput?: ApplyInput }).applyInput;

let attack: ScenarioRumor[] = []; // this incident's copycats: kept for the RUN-off replay, cleared on Reset
let timers: ReturnType<typeof setTimeout>[] = [];
let headlineAt = 0; // Date.now() when the headline landed
let recallFollowups = false; // set when a defense with "keep recalling" is applied
let seq = 0;

function clearTimers() { for (const t of timers) clearTimeout(t); timers = []; }

/** Reset: forget the attack entirely. */
export function resetCopycats() { clearTimers(); attack = []; recallFollowups = false; }

/** A headline landed (shock or the rewind replay): copycats are timed from here. */
export function headlineLanded() { clearTimers(); headlineAt = Date.now(); recallFollowups = false; schedule(); }

/** The red team's headlines are ready (moderated). They land on the live feed at their times after the headline. */
export function armCopycats(rumors: ScenarioRumor[]) {
  if (!copycatsEnabled() || !applyInput()) return;
  attack = rumors.slice(0, DELAYS().length);
  schedule();
}

/** The defense was applied: from now on each new copycat is recalled if the plan keeps recalling. */
export function defenseApplied(keepsRecalling: boolean) { recallFollowups = keepsRecalling; }

/** What the screen and tests can see. */
export const copycatState = () => ({ armed: attack.length, pending: timers.length, recallFollowups });

function schedule() {
  clearTimers();
  if (!attack.length || !headlineAt) return;
  const w = state.world;
  DELAYS().slice(0, attack.length).forEach((at, i) => {
    const wait = Math.max(0, headlineAt + at - Date.now());
    const t = setTimeout(() => { timers = timers.filter((x) => x !== t); if (state.world === w) land(attack[i]!, i); }, wait);
    timers.push(t);
  });
}

function land(r: ScenarioRumor, i: number) {
  const w = state.world;
  const apply = applyInput();
  if (!apply || w.bank.failed) return;
  const id = `copycat-${++seq}`;
  apply(w, { kind: "rumor", id, text: r.text, poster: r.poster, claimsSource: r.claimsSource, intensity: r.intensity ?? 0.95 });
  emit("post", { id, text: r.text, poster: r.poster, isJudge: false, copycat: true, n: i + 1, source: "redteam" });
  if (w.safety && recallFollowups) {
    const t = setTimeout(() => {
      timers = timers.filter((x) => x !== t);
      if (state.world !== w) return;
      apply(w, { kind: "recall", postId: id });
      emit("recall", { passHolders: w.depositors.filter((d) => d.hasPass).length, copycat: true, postId: id });
    }, RECALL_AFTER_MS);
    timers.push(t);
  }
}
