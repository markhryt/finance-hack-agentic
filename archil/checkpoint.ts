// Real Archil checkpoints. `archil checkpoints create` needs a mounted disk;
// every serverless exec VM has the disk mounted at /mnt/archil and the archil
// CLI preinstalled, so one exec = one checkpoint (measured 15–20 ms inside,
// ~120–150 ms round trip). No long-lived sandbox, no mount token.
import { disk, now, ms, log, withTimeout } from "./config.ts";

const SAFE = /^[A-Za-z0-9_-]{1,100}$/;

export interface CheckpointResult {
  name: string;
  ms: number;        // round trip from the server
  archilMs?: number; // Archil's own timing.totalMs for the exec
}

export async function checkpoint(name: string): Promise<CheckpointResult> {
  if (!SAFE.test(name)) throw new Error(`bad checkpoint name: ${name}`);
  const t = now();
  const r: any = await withTimeout((await disk()).exec(`archil checkpoints create /mnt/archil ${name}`), 5000, `checkpoint ${name}`);
  if (r.exitCode !== 0) throw new Error(`checkpoint ${name} failed: ${(r.stderr || r.stdout || "").trim().slice(0, 300)}`);
  const res = { name, ms: ms(t), archilMs: r.timing?.totalMs };
  log(`checkpoint ${name} ${res.ms} ms`);
  return res;
}
