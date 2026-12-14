// RUN's brain: plain, deterministic rules. No LLM, no network, < 1 ms per call,
// so a demo beat can never stall on it. Every number it shows is computed from
// the World it is given, and every rule says in words why it fired.
//
//   detectSpike   withdrawals per second jump far above normal   → event "spike"
//   patientZero   which post the panicking depositors read       → event "trace"
//   trustScore    how believable that post is, factor by factor  → event "trust"
//   honestyGate   blocks a bank message that promises too much   → event "blocked"
//
// `Brain` runs the first three automatically from the server tick, in order,
// spaced ~1 s apart so the screen can play each beat.
//
// One optional network helper: hoax memory (hoax-memory.ts, MongoDB Atlas vector
// search). The Brain starts its lookups fire-and-forget; trustScore only reads the
// cached result, so it stays synchronous and the rules above stay < 1 ms.
import type { Depositor, Post, World } from "../shared/types.ts";
import { hoaxMemory, type HoaxMemory } from "./hoax-memory.ts";

const TICK_MS = 250;
const fmt$ = (n: number) => (n >= 1e9 ? `$${+(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`);

// ── 1. Spike detector ───────────────────────────────────────────────────────

export interface SpikeData {
  detected: true;
  tick: number;
  outflowPerSec: number;   // $ leaving per second over the last second
  baselinePerSec: number;  // $ per second before
  multiple: number;        // outflow / baseline
  queued: number;          // depositors in line or gone
  queuedJump: number;      // new ones in the last 2 s
  reason: string;
}

/** Window rule: last 1 s of outflow vs the calm baseline, plus how fast the line grew. */
export function detectSpike(cashByTick: number[], queuedByTick: number[], startCash: number, tick: number): SpikeData | null {
  const n = cashByTick.length;
  if (n < 6) return null;
  const outflow = (from: number, to: number) => Math.max(0, cashByTick[from] - cashByTick[to]);
  const recent = outflow(n - 5, n - 1); // last 4 ticks = 1 s
  const calmTicks = Math.max(1, n - 5);
  const baselinePerTick = outflow(0, n - 5) / calmTicks;
  const floorPerSec = startCash * 0.005; // 0.5 %/s counts as normal noise
  const baselinePerSec = Math.max(baselinePerTick * 4, floorPerSec);
  const queued = queuedByTick[n - 1];
  const queuedJump = queued - queuedByTick[Math.max(0, n - 9)];
  const multiple = recent / baselinePerSec;
  const cashSpike = recent >= startCash * 0.03 && multiple >= 3;
  const lineSpike = queuedJump >= 5;
  if (!cashSpike && !lineSpike) return null;
  return {
    detected: true,
    tick,
    outflowPerSec: Math.round(recent),
    baselinePerSec: Math.round(baselinePerSec),
    multiple: Math.round(multiple * 10) / 10,
    queued,
    queuedJump,
    reason: cashSpike
      ? `${fmt$(recent)}/s leaving vs ${fmt$(baselinePerSec)}/s normal (${Math.round(multiple)}×)`
      : `${queuedJump} depositors joined the line in 2 s`,
  };
}

// ── 2. Patient Zero ─────────────────────────────────────────────────────────

export interface TraceData {
  postId: string;
  poster: string;
  text: string;
  claimsSource?: string;
  panicked: number;          // depositors queued, gone or very afraid
  readIt: number;            // of those, how many read this post
  viaFriend: number;         // panicked without reading it, but a friend did
  share: number;             // readIt / panicked, 0..1
  copiedBy: string[];
  links: Array<{ from: string; to: string; via: "read" | "friend" }>; // for the red outbreak lines
  reason: string;
}

const isPanicked = (d: Depositor) => d.status === "queued" || d.status === "gone" || d.fear >= 0.6;

/**
 * Patient Zero = the most alarming post that most panicking depositors read.
 * Readership alone isn't enough: everyone has also read the ordinary news
 * (rate decisions, earnings), which can't explain a sudden run. So: keep the
 * posts read by at least half of the panicking depositors, then pick the least
 * trustworthy one (unsourced, impossible numbers, panic wording); the newest
 * wins a tie. Friends of readers count as second-hand spread.
 */
export function patientZero(w: World, memory: HoaxMemory = hoaxMemory): TraceData | null {
  const panicked = w.depositors.filter(isPanicked);
  if (!panicked.length || !w.posts.length) return null;
  const scored = w.posts.map((post, i) => ({
    post,
    readers: panicked.filter((d) => d.readPostIds?.includes(post.id)),
    when: Number.isFinite(post.postedAt) ? post.postedAt : -i,
  }));
  const top = Math.max(...scored.map((s) => s.readers.length));
  if (!top) return null;
  const best = scored
    .filter((s) => s.readers.length >= Math.max(1, top * 0.5))
    .map((s) => ({ ...s, trust: trustScore(s.post, w, memory).score }))
    .sort((a, b) => a.trust - b.trust || b.when - a.when || b.readers.length - a.readers.length)[0];
  const { post, readers } = best;
  const readerIds = new Set(readers.map((d) => d.id));
  const links: TraceData["links"] = readers.map((d) => ({ from: d.id, to: post.id, via: "read" as const }));
  let viaFriend = 0;
  for (const d of panicked) {
    if (readerIds.has(d.id)) continue;
    const friend = d.friends?.find((f) => readerIds.has(f));
    if (friend) {
      viaFriend++;
      links.push({ from: d.id, to: friend, via: "friend" });
    }
  }
  const share = readers.length / panicked.length;
  return {
    postId: post.id,
    poster: post.poster,
    text: post.text,
    claimsSource: post.claimsSource,
    panicked: panicked.length,
    readIt: readers.length,
    viaFriend,
    share: Math.round(share * 100) / 100,
    copiedBy: post.copiedBy ?? [],
    links: links.slice(0, 80),
    reason: `${readers.length} of ${panicked.length} panicking depositors read this post${viaFriend ? `, ${viaFriend} more heard it from a friend who did` : ""}`,
  };
}

// ── 3. Trust score ──────────────────────────────────────────────────────────

export interface TrustFactor { label: string; delta: number; detail: string }
export interface TrustData {
  postId: string;
  score: number;                                  // 0..100
  verdict: "LIKELY FAKE" | "UNVERIFIED" | "PLAUSIBLE";
  factors: TrustFactor[];                         // why, in order of weight
}

/** Accounts the bank treats as known sources. Anything else is "unknown account". */
export const KNOWN_SOURCES = ["@firstcitybank", "@reuters", "@ap", "@bloomberg", "@wsj", "@fdicgov", "@federalreserve"];
const URGENCY = /\b(breaking|urgent|hours?|tonight|tomorrow|freez\w*|frozen|collapse\w*|insolv\w*|get (your )?(money|cash) out|run on|bank run|halt\w*|before it'?s too late)\b/gi;
const URL = /https?:\/\/\S+/i;

/** Dollar amounts in text, in dollars ("$2B" → 2e9, "$500 million" → 5e8). */
export function dollarAmounts(text: string): number[] {
  const out: number[] = [];
  // "$5,000,000" (thousands separators), "$2.5B", "$500 million"
  const re = /\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(k|m|b|bn|thousand|million|billion)?\b/gi;
  for (let m; (m = re.exec(text)); ) {
    const v = parseFloat(m[1].replace(/,/g, ""));
    const u = (m[2] ?? "").toLowerCase();
    out.push(v * (u.startsWith("b") ? 1e9 : u === "m" || u === "million" ? 1e6 : u === "k" || u === "thousand" ? 1e3 : 1));
  }
  return out;
}

export function trustScore(post: Post, w: World, memory: HoaxMemory = hoaxMemory): TrustData {
  const factors: TrustFactor[] = [];
  const text = post.text ?? "";
  const handle = (post.poster ?? "").toLowerCase();

  const hoax = memory.factor(post.id); // cached Atlas vector-search match, or null (never waits)
  if (hoax) factors.push(hoax);

  if (post.claimsSource && !URL.test(text))
    factors.push({ label: "Unverifiable source", delta: -30, detail: `Says "${post.claimsSource}" but gives no link to check` });
  else if (!post.claimsSource && !URL.test(text))
    factors.push({ label: "No source at all", delta: -20, detail: "No outlet, document or link behind the claim" });

  if (!KNOWN_SOURCES.includes(handle))
    factors.push({ label: "Unknown account", delta: -20, detail: `${post.poster || "Anonymous"} is not a known news outlet or regulator` });

  const balanceSheet = (w.bank.startCash ?? w.bank.cash) * 2.2; // cash + securities in this sim, order of magnitude
  const biggest = Math.max(0, ...dollarAmounts(text));
  if (biggest > balanceSheet)
    factors.push({ label: "Numbers don't add up", delta: -25, detail: `Claims ${fmt$(biggest)}; the bank's whole balance sheet is about ${fmt$(balanceSheet)}` });

  const urgency = [...new Set((text.match(URGENCY) ?? []).map((s) => s.toLowerCase()))];
  if (urgency.length)
    factors.push({ label: "Panic wording", delta: -Math.min(15, 5 * urgency.length + 5), detail: `"${urgency.slice(0, 3).join('", "')}"` });

  const copies = post.copiedBy?.length ?? 0;
  if (copies >= 3) factors.push({ label: "Copy-paste spread", delta: -6, detail: `Re-posted word for word by ${copies} accounts` });

  if (KNOWN_SOURCES.includes(handle)) factors.push({ label: "Known source", delta: +10, detail: `${post.poster} is a verified outlet` });

  const score = Math.max(0, Math.min(100, 100 + factors.reduce((s, f) => s + f.delta, 0)));
  factors.sort((a, b) => a.delta - b.delta);
  return { postId: post.id, score, verdict: score < 30 ? "LIKELY FAKE" : score < 60 ? "UNVERIFIED" : "PLAUSIBLE", factors };
}

// ── 4. Honesty gate ─────────────────────────────────────────────────────────

export interface GateResult {
  blocked: boolean;
  claim: string;           // the message RUN was asked to send
  rule?: string;           // which rule blocked it
  reason: string;
  rewrite: string;         // what the bank says instead (always verified facts)
}

const OVERPROMISE = /(100\s*%|fully|completely|totally|all\s+deposits|every\s+(dollar|deposit|penny)).{0,40}(guarantee\w*|insured|safe|protected)|guarantee\w*\s+(all|every|100)|(no|zero)\s+risk|can'?t\s+fail|risk[- ]free/i;

/** Blocks messages that promise more than the bank can prove. Returns an honest rewrite either way. */
export function honestyGate(w: World, message: string, trust?: TrustData | null): GateResult {
  const limit = w.bank.insuredLimit ?? 250000;
  const over = w.depositors.filter((d) => d.balance > limit).length;
  const rumorNote = trust ? ` The viral report is unverified (trust score ${trust.score}/100).` : "";
  const rewrite = `Verified: deposits are insured up to ${fmt$(limit)} per depositor. Withdrawals are open.${rumorNote}`;

  if (OVERPROMISE.test(message))
    return {
      blocked: true,
      claim: message,
      rule: "no-overpromise",
      reason: `Not true: insurance covers up to ${fmt$(limit)} per depositor${over ? ` (${over} depositors hold more)` : ""}. A bank can't promise 100%.`,
      rewrite,
    };
  for (const amt of dollarAmounts(message))
    if (amt > w.bank.cash && /\b(reserves?|cash|on hand|liquid\w*)\b/i.test(message))
      return { blocked: true, claim: message, rule: "numbers-match-books", reason: `Claims ${fmt$(amt)} on hand; the books show ${fmt$(w.bank.cash)}.`, rewrite };
  return { blocked: false, claim: message, reason: "Matches the bank's verified facts.", rewrite: message };
}

// ── Brain: runs the beats in order from the server tick ──────────────────────

export type BrainEvent = { kind: "spike" | "trace" | "trust"; data: Record<string, unknown> };

const BEAT_GAP_TICKS = 4; // ~1 s between spike → trace → trust on screen

export class Brain {
  readonly memory: HoaxMemory;
  constructor(memory: HoaxMemory = hoaxMemory) { this.memory = memory; }
  private cash: number[] = [];
  private queued: number[] = [];
  private spikeAt = -1;
  private stage: "watch" | "trace" | "trust" | "done" = "watch";
  lastSpike: SpikeData | null = null;
  lastTrace: TraceData | null = null;
  lastTrust: TrustData | null = null;

  /** New attack (headline) or reset: forget everything. */
  reset() {
    this.cash = [];
    this.queued = [];
    this.spikeAt = -1;
    this.stage = "watch";
    this.lastSpike = this.lastTrace = this.lastTrust = null;
    this.memory.clear();
  }

  /** Call once per tick. Returns the beats that fire on this tick (usually none). */
  observe(w: World): BrainEvent[] {
    if (w.bank.failed || !w.safety) return []; // RUN off (rewind replay) or bank dead: brain stays quiet
    // Hoax memory: start a lookup for each new post (cheap Map check; the lookup itself is async).
    for (const p of w.posts) if (!KNOWN_SOURCES.includes((p.poster ?? "").toLowerCase())) this.memory.note(p);
    this.cash.push(w.bank.cash);
    this.queued.push(w.depositors.filter((d) => d.status === "queued" || d.status === "gone").length);
    if (this.cash.length > 120) { this.cash.shift(); this.queued.shift(); }
    const out: BrainEvent[] = [];
    const n = this.cash.length;

    if (this.stage === "watch") {
      const s = detectSpike(this.cash, this.queued, w.bank.startCash, w.tick);
      if (s) {
        this.lastSpike = s;
        this.spikeAt = n;
        this.stage = "trace";
        out.push({ kind: "spike", data: { ...s } });
      }
    } else if (this.stage === "trace" && n - this.spikeAt >= BEAT_GAP_TICKS) {
      const t = patientZero(w, this.memory);
      if (t) {
        this.lastTrace = t;
        this.stage = "trust";
        this.spikeAt = n;
        out.push({ kind: "trace", data: { ...t } });
      }
    } else if (this.stage === "trust" && n - this.spikeAt >= BEAT_GAP_TICKS && this.lastTrace) {
      const post = w.posts.find((p) => p.id === this.lastTrace!.postId);
      if (post) {
        this.lastTrust = trustScore(post, w, this.memory);
        this.stage = "done";
        if (this.lastTrust.score < 30) {
          const at = new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
          this.memory.learn(post.text, `this stage, ${at}`); // a reworded retry or a rewind replay now matches it
        }
        out.push({ kind: "trust", data: { ...this.lastTrust } });
      }
    }
    return out;
  }

  /** Everything RUN concluded, for bank/forensics.json on the Archil disk. */
  forensics() {
    return { spike: this.lastSpike, trace: this.lastTrace && { ...this.lastTrace, links: this.lastTrace.links.length }, trust: this.lastTrust };
  }
}

export { TICK_MS };
