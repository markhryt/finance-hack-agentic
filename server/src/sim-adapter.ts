// Wraps p1's sim/index.ts into the server's four-function Sim shape, with tick() handing back the sim's events.
// Wiring it into the loader is #4; emitting the events is #6.
import * as real from "../../sim/index.ts";
import type { DefensePlan, SimEvent, StepInput, WorldState } from "../../sim/index.ts";
import type { Sim } from "./sim-stub.ts";

export type { SimEvent };

/** A Sim whose tick returns the sim's own events (every kind, unfiltered). */
export interface EventSim extends Sim {
  tick(w: Parameters<Sim["tick"]>[0]): SimEvent[];
  /** Any instant sim input (brake, message, borrow_fed, ...) applied to the world in place. Its events come out with the next tick's. */
  applyInput(w: Parameters<Sim["tick"]>[0], input: StepInput): void;
  /** Apply a defense plan (the futures winner) to the live world: the same actions runFast applied in every future. */
  applyPlan(w: Parameters<Sim["tick"]>[0], plan: DefensePlan): void;
}

// The server types its world as shared World; at runtime it is the sim's WorldState (made by newWorld below).
const sw = (w: Parameters<Sim["tick"]>[0]) => w as WorldState;

export const simAdapter: EventSim = {
  newWorld: (seed) => real.newWorld(seed), // also clears the module-global event buffer
  // Everything the sim logged since the last tick: this tick's events plus any from join/withdraw/headline/defense
  // calls made in between. Draining here keeps the buffer from growing or leaking into the next world.
  tick(w) {
    real.applyInPlace(sw(w), { kind: "tick" });
    return real.drainEvents();
  },
  injectHeadline: (w, text, poster) => real.injectHeadline(sw(w), text, poster),
  applyDefense: (w) => real.applyDefense(sw(w)),
  applyInput(w, input) { real.applyInPlace(sw(w), input); },
  applyPlan: (w, plan) => real.applyPlan(sw(w), plan),
  // The sim's own withdraw input: the Depositor joins the back of the line and is paid in turn at whatever pace the Brake allows.
  withdraw: (w, depositorId) => real.withdraw(sw(w), depositorId),
};

/** Events from any Sim's tick: the adapter's list, or [] for the stand-in whose tick returns nothing. */
export function tickEvents(sim: Sim, w: Parameters<Sim["tick"]>[0]): SimEvent[] {
  const out: unknown = sim.tick(w);
  return Array.isArray(out) ? (out as SimEvent[]) : [];
}
