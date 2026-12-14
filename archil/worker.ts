// "You can't kill the bodyguard": RUN's decision worker is a real Archil
// sandbox with the bank disk mounted (subdirectory worker/). Every RUN decision
// is appended to worker/decisions.jsonl through that sandbox. The kill test
// really stops + deletes it, boots a replacement on the same disk, and counts
// the decisions from inside the new sandbox: decisionsLost is measured, not assumed.
import { archil, cfg, disk, now, ms, log, SESSION } from "./config.ts";

const MOUNT = "/mnt/archil";
// Sibling folder per server process. Archil refuses a mount that overlaps another
// sandbox's write mount ("force mount will revoke … delegations"), so a worker left
// over from a previous process (or a teammate's server) must not share our folder tree.
const DIR = `workers/${SESSION}`;

export class Worker {
  private sb: any = null;
  private booting: Promise<any> | null = null;
  private n = 0;
  recorded = 0;
  private booted = false;
  /** The last record() still in flight: the kill test waits for it before counting. */
  pending: Promise<unknown> = Promise.resolve();
  killed = 0;
  /** One log file per attack, so the kill test counts only this attack's decisions. */
  log = `${MOUNT}/decisions.jsonl`;

  /** Called at each new headline: start a fresh decision log (old ones stay on the disk). */
  newAttack(tag: string) {
    this.log = `${MOUNT}/decisions-${tag.replace(/[^\w-]/g, "")}.jsonl`;
    this.recorded = 0;
  }

  get name(): string {
    return this.sb?.name ?? "";
  }

  private async boot() {
    const d = await disk();
    // Each server process mounts its own folder: a worker left over from a previous
    // process (it self-deletes after 5 idle minutes) then can't hold up our mount.
    if (!this.booted) await d.putObject(`${DIR}/.keep`, "").catch(() => {});
    this.booted = true;
    const name = `run-worker-${SESSION}-${++this.n}`;
    const t = now();
    const sb: any = await archil.createSandbox({
      name,
      mounts: [{ disk: cfg.diskId, path: MOUNT, subdirectory: DIR, queueMs: 30000 }],
      idleTtlSeconds: 300,
      onTimeout: "delete", // Free plan: never leave sandboxes running
      labels: { app: "run", role: "worker" },
    });
    sb.name ??= name;
    log(`worker ${name} up in ${ms(t)} ms`);
    return sb;
  }

  /** Start the worker if it isn't running. Safe to call repeatedly. */
  ensure(): Promise<any> {
    if (this.sb) return Promise.resolve(this.sb);
    this.booting ??= this.boot()
      .then((sb) => (this.sb = sb))
      .finally(() => (this.booting = null));
    return this.booting;
  }

  /** Append one decision through the worker sandbox (durable on the Archil disk before it returns). */
  async record(decision: Record<string, unknown>) {
    const sb = await this.ensure();
    const line = Buffer.from(JSON.stringify({ ...decision, at: new Date().toISOString(), by: this.name }) + "\n").toString("base64");
    const r = await sb.exec(`echo ${line} | base64 -d >> ${this.log} && sync && wc -l < ${this.log}`);
    if ((r.exitCode ?? 0) !== 0) throw new Error(`record failed: ${r.stderr}`);
    this.recorded = Number(r.stdout.trim()) || this.recorded + 1;
  }

  /** Kill the running worker for real and bring up a replacement on the same disk. */
  async kill(made = 0) {
    await this.pending;
    const old = await this.ensure();
    const oldName = this.name;
    // Expected = every decision the engine made this attack, not just the ones the worker confirmed writing:
    // a write that failed must count as lost, or "0 lost" could never be anything else.
    const expected = Math.max(this.recorded, made);
    const t = now();
    this.sb = null;
    // Stop the old one and boot the replacement at the same time; the new mount
    // waits (queueMs) for the old one to release the disk.
    const stopping = old.stop().then(() => old.delete()).catch((e: unknown) => log("old worker cleanup:", String(e).slice(0, 200)));
    const sb = await this.ensure();
    const r = await sb.exec(`touch ${this.log} && wc -l < ${this.log}`);
    const recoveryMs = ms(t);
    void stopping; // the old sandbox finishes stopping in the background (~2.5 s); the screen doesn't wait for it
    const onDisk = Number(String(r.stdout).trim()) || 0;
    this.killed++;
    log(`kill: ${oldName} → ${this.name}, ${onDisk}/${expected} decisions on disk, ${recoveryMs} ms`);
    return { killedSandbox: oldName, newSandbox: this.name, decisionsOnDisk: onDisk, decisionsLost: Math.max(0, expected - onDisk), recoveryMs };
  }

  /** Clean up (harness / shutdown). */
  async stop() {
    const sb = this.sb;
    this.sb = null;
    if (sb) await sb.stop().then(() => sb.delete()).catch(() => {});
  }
}
