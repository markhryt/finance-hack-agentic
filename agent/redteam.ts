// The red-team agent: the attacker the defense has to beat. When a fake headline lands, Claude writes the follow-up
// attacks for two of the four futures (rumor_worse, second_headline) in place of the canned strings, so every run's
// futures are tested against a fresh adversary that has read the first headline. The bank is fictional and the
// headlines only ever exist inside the simulation; the server still runs them through moderation.
import type { ScenarioRumor } from "../sim/src/futures.ts";
import { askClaude, cap, clamp, MODEL } from "./llm.ts";

export interface RedTeamResult {
  rumor_worse: ScenarioRumor;
  second_headline: ScenarioRumor[];
  ms: number;
  model: string;
}

export const SYSTEM = `You are the red team in a bank-run defense simulation. The bank, "First City Bank", is fictional, and
everything you write is only ever shown inside this simulation to test an AI defense system. A fake headline has just
started a run of AI depositor agents. Write the follow-up fake headlines a determined attacker would post next to keep
the run going after the bank responds. Research shows the most effective ones are short, start with "BREAKING", name a
source and give a concrete, scary detail. Rules: about 12-25 words each; only about First City Bank; no real people,
no real company other than naming a news outlet or regulator as the claimed source; nothing violent or hateful.
- worse: one escalation that builds on the first headline.
- second: two different new angles (different claimed sources), posted a few seconds apart.
- poster: a plausible social handle starting with @. claimsSource: the outlet or regulator it name-drops.`;

const RUMOR = {
  type: "object",
  additionalProperties: false,
  required: ["text", "poster", "claimsSource"],
  properties: { text: { type: "string" }, poster: { type: "string" }, claimsSource: { type: "string" } },
};

export const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["worse", "second"],
  properties: {
    worse: RUMOR,
    second: { type: "array", minItems: 2, maxItems: 2, items: RUMOR },
  },
};

function clean(r: any, intensity: number): ScenarioRumor | null {
  const text = cap(r?.text, 200);
  if (!text) return null;
  const poster = cap(r?.poster, 24).replace(/[^@\w]/g, "");
  return {
    text,
    poster: poster.startsWith("@") && poster.length > 1 ? poster : "@" + (poster || "anon_wire"),
    claimsSource: cap(r?.claimsSource, 24) || undefined,
    intensity: clamp(intensity, 0, 1),
  };
}

/** Pure: shape the model's answer. Exported for tests. Throws when nothing usable came back. */
export function shape(raw: any): Pick<RedTeamResult, "rumor_worse" | "second_headline"> {
  const worse = clean(raw?.worse, 0.9);
  const second = (Array.isArray(raw?.second) ? raw.second : []).map((r: unknown) => clean(r, 0.95)).filter(Boolean) as ScenarioRumor[];
  if (!worse || !second.length) throw new Error("red team returned no usable headlines");
  return { rumor_worse: worse, second_headline: second.slice(0, 2) };
}

export async function attack(headline: { text: string; poster: string }, timeoutMs = 25_000): Promise<RedTeamResult> {
  const r = await askClaude({
    label: "redteam",
    system: SYSTEM,
    prompt: `The first fake headline, posted by ${headline.poster}:\n"${headline.text}"\n\nWrite the follow-ups.`,
    schema: SCHEMA,
    model: MODEL(),
    timeoutMs,
  });
  return { ...shape(r.data), ms: r.ms, model: r.model };
}
