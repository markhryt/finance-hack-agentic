// Shared config + tiny helpers for the Archil engine.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as archil from "disk";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Load ../.env when the server didn't (keys never live in git).
const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const REGION = process.env.ARCHIL_REGION ?? "aws-us-east-1";
const host = REGION.replace(/^aws-/, "") + ".aws";
export const cfg = {
  key: process.env.ARCHIL_API_KEY ?? "",
  region: REGION,
  diskId: process.env.ARCHIL_DISK_ID ?? "dsk-000000000026c67e",
  /** ARCHIL=off is the emergency stage-Wi-Fi switch. */
  live: process.env.ARCHIL !== "off" && !!process.env.ARCHIL_API_KEY,
  control: `https://control.green.${host}.prod.archil.com`,
  s3: `https://s3.green.${host}.prod.archil.com`,
  /** Folder with p1's sim sources (index.ts exporting runFast/newWorld). */
  simDir: process.env.SIM_DIR ?? path.join(ROOT, "sim", "src"),
};

/** Unique per server process; checkpoint/branch names can never be reused. */
export const SESSION = Date.now().toString(36).slice(-5);

let diskP: Promise<archil.Disk> | null = null;
export function disk(): Promise<archil.Disk> {
  if (!diskP) {
    archil.configure({ apiKey: cfg.key, region: cfg.region });
    diskP = archil.getDisk(cfg.diskId);
    diskP.catch(() => (diskP = null));
  }
  return diskP;
}
export { archil };

export const now = () => performance.now();
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const ms = (t0: number) => Math.round(now() - t0);

export function stats(xs: number[]) {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return { median: 0, p95: 0 };
  const q = (p: number) => Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]);
  return { median: q(0.5), p95: q(0.95) };
}

/** Reject after `msLimit` so a hung Archil call (exec, putObject, fetch) can never stall a beat or every later write. */
export function withTimeout<T>(p: Promise<T>, msLimit: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out after ${msLimit} ms`)), msLimit); }),
  ]).finally(() => clearTimeout(timer));
}

/** Read a file from the disk via S3: at a checkpoint (versionId) or on a branch. */
export async function s3Read(key: string, opts: { versionId?: string; branch?: string } = {}) {
  const bucket = opts.branch && opts.branch !== "main" ? `${cfg.diskId}.${opts.branch}` : cfg.diskId;
  const q = opts.versionId ? `?versionId=${encodeURIComponent(opts.versionId)}` : "";
  const res = await fetch(`${cfg.s3}/${bucket}/${key}${q}`, { headers: { Authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(4000) });
  return { status: res.status, text: res.ok ? await res.text() : "" };
}

export function log(...a: unknown[]) {
  console.log("[archil]", ...a);
}
