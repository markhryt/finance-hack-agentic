// Real Archil checkpoint diff: GET /api/disks/{id}/checkpoints/{from}/diff/{to}.
// Both checkpoints are on the root branch. The API returns metadata only, so
// for each changed JSON file we read both versions via S3 (?versionId=<cp>)
// and turn them into readable field changes for the screen's Diff Drawer.
import type { ArchilDiffData } from "./contract.ts";
import { cfg, now, ms, sleep, s3Read, log } from "./config.ts";

const MAX_FILES = 8;
const MAX_LINES = 12;

async function diffEntries(from: string, to: string) {
  const url = `${cfg.control}/api/disks/${cfg.diskId}/checkpoints/${from}/diff/${to}?max-keys=200`;
  // Retry only `checkpoint_not_flushed` (about 0.5 s after a checkpoint), and give up after ~4 s: the server's beat limit is 6 s.
  for (let i = 0; ; i++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(3000) });
    const body: any = await res.json().catch(() => ({}));
    if (res.ok) return (body.data?.entries ?? []) as any[];
    if (res.status === 503 && /not_flushed/i.test(JSON.stringify(body)) && i < 16) {
      await sleep(250);
      continue;
    }
    throw new Error(`diff ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  }
}

/** Flatten JSON into "a.b.c" → value, so changes read like `bank.brakeOn: false → true`. */
function flat(v: unknown, prefix = "", out: Record<string, string> = {}) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v)) flat(x, prefix ? `${prefix}.${k}` : k, out);
  } else if (Array.isArray(v) && v.length && typeof v[0] === "object" && v[0]) {
    (v as any[]).forEach((x, i) => flat(x, `${prefix}[${x?.id ?? i}]`, out)); // by id when there is one
  } else out[prefix || "value"] = JSON.stringify(typeof v === "number" && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v); // 0.0779999 → 0.08
  return out;
}

const NOISE = /(^|\.)(tick|lastCheckpoint|lastFutures\w*|readPostIds|postedAt)$/;

function fieldChanges(before: string, after: string): string[] {
  let a: Record<string, string>, b: Record<string, string>;
  try {
    a = flat(before ? JSON.parse(before) : {});
    b = flat(after ? JSON.parse(after) : {});
  } catch {
    return [];
  }
  const lines: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[k] === b[k] || NOISE.test(k)) continue;
    if (k === "value" && (a[k] === "[]" || b[k] === "[]" || a[k] === undefined || b[k] === undefined)) continue; // empty list ↔ first entry
    lines.push(`${k}: ${a[k] ?? "∅"} → ${b[k] ?? "∅"}`);
  }
  // Most telling changes first: bank fields, then decisions, then depositors.
  const rank = (l: string) => (l.startsWith("bank.") ? 0 : l.includes("move") || l.includes("decision") ? 1 : 2);
  return lines.sort((x, y) => rank(x) - rank(y));
}

export async function showDiffLive(from: string, to: string): Promise<ArchilDiffData> {
  const t = now();
  const entries = await diffEntries(from, to);
  const apiMs = ms(t);
  const files = entries
    .filter((e) => e.kind === "file" && e.path !== "bank/snapshot.json") // snapshot duplicates world+accounts+feed
    .slice(0, MAX_FILES);
  const out = await Promise.all(
    files.map(async (e) => {
      const p = e.path.replace(/^\//, "");
      const [before, after] = await Promise.all([
        e.change === "added" ? { text: "" } : s3Read(p, { versionId: from }),
        e.change === "removed" ? { text: "" } : s3Read(p, { versionId: to }),
      ]);
      const lines = p.endsWith(".json") ? fieldChanges(before.text, after.text) : [];
      return { path: p, change: e.change, sizeBefore: e.old?.size, sizeAfter: e.new?.size, lines: lines.slice(0, MAX_LINES).concat(lines.length > MAX_LINES ? [`… +${lines.length - MAX_LINES} more`] : []) };
    }),
  );
  log(`diff ${from} → ${to}: ${entries.length} entries, api ${apiMs} ms`);
  // Drop JSON files whose bytes changed but whose fields didn't (e.g. re-serialised feed).
  const shown = out.filter((f) => f.change !== "modified" || !f.path.endsWith(".json") || f.lines.length);
  return { diskId: cfg.diskId, branch: "main", from, to, files: shown, ms: apiMs, mode: "live" };
}

/** ARCHIL=off: compare two in-memory snapshots, clearly marked fallback. */
export function showDiffOffline(before: unknown, after: unknown): ArchilDiffData {
  const lines = fieldChanges(JSON.stringify(before ?? {}), JSON.stringify(after ?? {}));
  return { diskId: "offline", branch: "main", from: "pre-brake", to: "post-brake", files: [{ path: "bank/snapshot.json", change: "modified", lines: lines.slice(0, MAX_LINES) }], ms: 0, mode: "fallback" };
}
