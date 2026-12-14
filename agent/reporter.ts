// The incident reporter: once the defense is applied, Claude writes a short report of what happened and one lesson
// for next time. Code decides whether it may be shown: every number in the report must appear in the incident's own
// facts (the futures results, the trust score, ...). A report that cites a number the facts don't have is refused and
// a plain template report is used instead. The lesson goes into memory for the next incident's defense agent.
import { askClaude, cap, FAST_MODEL } from "./llm.ts";

export interface IncidentFacts {
  headline: string;
  trustScore: number | null;
  verdict: string | null;
  redTeam: string[];
  tested: { label: string; source: string; survived: number; worlds: number; keptPct: number }[];
  applied: { label: string; source: string; reason: string } | null;
  refused: { label: string; reason: string }[];
  depositors: { name: string; decision: string; verified: boolean }[];
  investigation?: { originPoster: string; verdict: string; confidence: number } | null;
}

export interface Report { summary: string; lesson: string; source: "agent" | "template"; ms?: number; model?: string; refusedBecause?: string }

export const SYSTEM = `You write the incident report for RUN, a bank's AI bodyguard against fake-news bank runs, in a simulation
with a fictional bank. You get the incident's facts as JSON. Write:
- summary: 2-3 short plain sentences, at most 60 words: what the fake headline claimed, what RUN tested and applied, and how it went.
- lesson: one concrete sentence (at most 35 words) the defense agent can act on next time: name which actions or plan shape did best
  or worst in this incident's futures, and how they compared (for example "Adding a 1-point rate rise to the recall
  kept more of the bank than the plain playbook"). Not a generic principle.
Use only the facts given. Every number you write must appear in the facts exactly as given (no rounding, no new
numbers, no totals you computed); you may also say "out of 100" and the $250,000 insured limit. Don't invent outcomes the facts don't state.`;

export const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "lesson"],
  properties: { summary: { type: "string" }, lesson: { type: "string" } },
};

/** Cap at n characters without cutting a sentence in half: back up to the last full stop when one fits. */
export function capSentences(s: unknown, n: number): string {
  const t = cap(s, 10_000);
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "));
  return end > n / 3 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "") + "…";
}

const numbers = (s: string) => (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/,/g, ""));

/** Pure: the numbers in `text` that the facts don't contain. Empty means the report passes. Exported for tests. */
export function unsupportedNumbers(text: string, facts: IncidentFacts): string[] {
  // Plus the fixed scales and rules the facts assume: scores out of 100, the $250,000 insured limit.
  // And the counts anyone can read off the facts (how many plans were tested, how many depositors stayed, ...).
  const counts = [facts.tested.length, facts.refused.length, facts.redTeam.length, facts.depositors.length,
    ...["stay", "withdraw"].map((d) => facts.depositors.filter((x) => x.decision === d).length)].map(String);
  const known = new Set([...numbers(JSON.stringify(facts)), ...counts, "100", "250000"]);
  return [...new Set(numbers(text))].filter((n) => !known.has(n));
}

/** The report code writes on its own: used when the agent is off, fails, or cites numbers the facts don't have. */
export function templateReport(f: IncidentFacts): Report {
  const won = f.tested.find((t) => t.label === f.applied?.label);
  const trust = f.trustScore === null ? "" : ` (trust score ${f.trustScore}/100)`;
  const applied = f.applied
    ? `The bank applied "${f.applied.label}"${f.applied.source === "agent" ? ", the defense agent's plan" : ""}${won ? `, which survived ${won.survived}/${won.worlds} futures and kept ${won.keptPct}% of the bank` : ""}.`
    : "No futures result was measured, so the bank used its playbook default.";
  const stayed = f.depositors.filter((d) => d.decision === "stay").length;
  const deps = f.depositors.length ? ` ${stayed} of ${f.depositors.length} AI depositors stayed.` : "";
  return {
    summary: `A fake headline claimed: "${cap(f.headline, 120)}"${trust}. ${f.tested.length ? `RUN tested ${f.tested.length} plans across the futures.` : "RUN ran its futures, but they reported no per-plan results."} ${applied}${deps}`,
    lesson: f.refused.length ? `Plans that overpromise get refused by the Honesty Gate; stick to the insured limit.` : `Recall early and keep recalling follow-ups.`,
    source: "template",
  };
}

export async function writeReport(f: IncidentFacts, timeoutMs = 25_000): Promise<Report> {
  const r = await askClaude<{ summary: string; lesson: string }>({
    label: "reporter",
    system: SYSTEM,
    prompt: `Incident facts:\n${JSON.stringify(f, null, 1)}`,
    schema: SCHEMA,
    model: FAST_MODEL(),
    timeoutMs,
  });
  const summary = capSentences(r.data.summary, 480), lesson = capSentences(r.data.lesson, 260);
  if (!summary) throw new Error("reporter returned an empty summary");
  const bad = unsupportedNumbers(`${summary} ${lesson}`, f);
  if (bad.length) return { ...templateReport(f), refusedBecause: `the report cited numbers not in the facts: ${bad.join(", ")}`, ms: r.ms, model: r.model };
  return { summary, lesson, source: "agent", ms: r.ms, model: r.model };
}
