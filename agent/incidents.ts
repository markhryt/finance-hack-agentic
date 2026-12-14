// The defense agent's memory: one line per incident (headline, the plans it tried, how each did in the futures,
// which one the bank used). The next incident's planner prompt gets the last few, so RUN gets better run to run.
// Local JSONL under .run-memory/ (gitignored). Never throws: memory is a bonus, not a dependency.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = process.env.RUN_MEMORY_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".run-memory");
const FILE = path.join(DIR, "incidents.jsonl");
const LESSONS = path.join(DIR, "lessons.jsonl");

export interface PlanOutcome { label: string; source: string; survived: number; worlds: number; cashPct: number; keptPct?: number; summary: string }
export interface Incident {
  at: string;
  headline: string;
  trustScore: number | null;
  plans: PlanOutcome[];
  chosen: string;
  /** Agent plans the Honesty Gate refused, with why. */
  rejected: { label: string; reason: string }[];
}

export function rememberIncident(i: Incident): void {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(FILE, JSON.stringify(i) + "\n");
  } catch { /* memory is optional */ }
}

export function recentIncidents(n = 5): Incident[] {
  try {
    const lines = fs.readFileSync(FILE, "utf8").trim().split("\n").filter(Boolean);
    return lines.slice(-n).map((l) => JSON.parse(l) as Incident);
  } catch {
    return [];
  }
}

/** A lesson from an incident report (agent/reporter.ts), fact-checked before it gets here. */
export function rememberLesson(headline: string, lesson: string): void {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(LESSONS, JSON.stringify({ at: new Date().toISOString(), headline, lesson }) + "\n");
  } catch { /* memory is optional */ }
}

export function recentLessons(n = 3): string[] {
  try {
    return fs.readFileSync(LESSONS, "utf8").trim().split("\n").filter(Boolean).slice(-n).map((l) => String(JSON.parse(l).lesson));
  } catch {
    return [];
  }
}

/** The memory as prompt text: what was tried and how it did, newest last, then the reports' lessons. */
export function memoryText(list = recentIncidents(), lessons = recentLessons()): string {
  const learned = lessons.length ? `\nLessons from past incident reports:\n${lessons.map((l) => `  - ${l}`).join("\n")}` : "";
  if (!list.length) return "No past incidents yet." + learned;
  return list
    .map((i, k) => {
      const plans = i.plans.map((p) => `  - ${p.label} (${p.source}): survived ${p.survived}/${p.worlds} worlds, kept ${p.keptPct ?? p.cashPct}% of the bank, ${p.cashPct}% cash avg. ${p.summary}`).join("\n");
      const rej = i.rejected.length ? `\n  Honesty Gate refused: ${i.rejected.map((r) => `${r.label} (${r.reason})`).join("; ")}` : "";
      return `Incident ${k + 1}: "${i.headline}" (trust ${i.trustScore ?? "?"}/100). Bank used: ${i.chosen}.\n${plans}${rej}`;
    })
    .join("\n") + learned;
}
