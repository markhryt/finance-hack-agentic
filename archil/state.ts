// The bank lives on the Archil disk. These files are the source of truth for
// checkpoints, the diff, the 20 futures and the rewind.
//   bank/world.json     tick, phase, bank (cash, brakeOn, message, credibility…), archil telemetry
//   bank/accounts.json  depositors (balance, fear, status, hasPass)
//   bank/feed.json      posts (the fake headline and who copied it)
//   bank/snapshot.json  the whole World, exactly as the server had it (rewind restores this)
//   bank/decisions.json RUN's decision log (written by onDefense)
import type { World } from "../shared/types.ts";
import { disk, now, ms, log, withTimeout } from "./config.ts";

const MIN_GAP_MS = 1000;

export function bankFiles(w: World): Record<string, unknown> {
  const { depositors, posts, ...rest } = w as World & Record<string, unknown>;
  return {
    "bank/world.json": rest,
    "bank/accounts.json": depositors,
    "bank/feed.json": posts,
    "bank/snapshot.json": w,
  };
}

export class StateSync {
  private inflight: Promise<void> | null = null;
  private pending: World | null = null;
  private last = 0;
  writes = 0;
  lastWriteMs = 0;

  /** Non-blocking: called every tick; writes at most once per second, never overlaps. */
  onTick(w: World) {
    this.pending = structuredClone(w);
    if (this.inflight || Date.now() - this.last < MIN_GAP_MS) return;
    this.drain();
  }

  private drain() {
    const w = this.pending;
    if (!w) return;
    this.pending = null;
    this.last = Date.now();
    this.inflight = this.write(w)
      .catch((e) => log("state write failed", String(e).slice(0, 200)))
      .finally(() => {
        this.inflight = null;
      });
  }

  /** Blocking: wait for any write in flight, then write this exact world. Used before checkpoints. */
  async flush(w: World) {
    if (this.inflight) await this.inflight;
    this.pending = null;
    await this.write(structuredClone(w));
  }

  private async write(w: World) {
    const t = now();
    const d = await disk();
    await withTimeout(
      Promise.all(Object.entries(bankFiles(w)).map(([key, v]) => d.putObject(key, JSON.stringify(v, null, 1), "application/json"))),
      5000,
      "state write",
    );
    this.writes++;
    this.lastWriteMs = ms(t);
    this.last = Date.now();
  }
}

export async function writeJson(key: string, v: unknown) {
  await withTimeout((await disk()).putObject(key, JSON.stringify(v, null, 1), "application/json"), 5000, `write ${key}`);
}
