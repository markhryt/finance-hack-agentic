// Runs INSIDE an Archil serverless exec VM (cwd = /mnt/archil, the bank disk).
// One process = one future: read the checkpointed world, play one bank move in
// one world scenario with p1's runFast, write the result next to it on the disk.
// Usage: node runtime/future.ts <tag> <index> <planId> <scenario>
import fs from "node:fs";
import os from "node:os";

const [tag, idx, moveId, scenario] = process.argv.slice(2);
const t0 = performance.now();

let sim: any;
try {
  sim = await import("./sim/" + "index.ts"); // p1's real sim, uploaded by the engine
} catch {
  sim = await import("./sim-stub.ts"); // stand-in until p1's sim is on main
}

// input.json: { world, plans, scenarioRumors } (older runs wrote the bare world).
const input = JSON.parse(fs.readFileSync(`futures/${tag}/input.json`, "utf8"));
const world = input.world ?? input;
const plan = (input.plans ?? []).find((p: any) => p.id === moveId);
const move = plan?.actions ? plan : moveId; // a full plan (agent or playbook), else the playbook id
const r = sim.runFast(world, move, scenario, undefined, { scenarioRumors: input.scenarioRumors ?? undefined });
const out = {
  index: Number(idx),
  moveId,
  scenario,
  survived: !!r.survived,
  failedAtTick: r.failedAtTick ?? null,
  cashLeftPct: Math.round(r.finalCashPct ?? 0),
  keptPct: Math.round(r.keptPct ?? r.finalCashPct ?? 0),
  withdrawalsTotal: r.withdrawalsTotal,
  simMs: Math.round(performance.now() - t0),
  vm: os.hostname(),
  sim: sim.STUB ? "stub" : "p1",
};
fs.mkdirSync(`futures/${tag}/results`, { recursive: true });
fs.writeFileSync(`futures/${tag}/results/${idx.padStart(2, "0")}.json`, JSON.stringify(out));
console.log(JSON.stringify(out));
