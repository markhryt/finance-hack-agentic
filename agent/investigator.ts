// The investigator: a Claude agent that works the rumor like an analyst instead of RUN's fixed Patient Zero rule.
// When the crowd starts panicking it gets tools over a snapshot of the news feed and the street (an MCP server: this
// file, started by Claude Code), digs, and reports where the run started, whether the post is fake, and its evidence.
//
//   list_posts      every post on the feed: who posted it, what it claims as a source, how many copied it
//   who_read        for one post: how many read it, how many of those are worried / in line / paid out, how many
//                   heard it from a friend who had read it (the spread) versus straight from the feed
//   poster_history  everything one handle posted, and whether it is a known outlet's verified account
//   check_source    does the outlet a post name-drops have its own account, and did it post anything like this?
//   search_hoaxes   the closest known bank-run hoaxes (21 real ones, paraphrased) by word overlap
//
// Code checks the report before it's shown: the origin must be a real post id, the evidence is capped, and when the
// investigator's verdict disagrees with RUN's rule-based trust score the screen flags it for a human. The verdict is
// advice: it never changes the trust score or the defense.
//
// env (server mode): INVESTIGATE_FILE (JSON {posts, depositors, tick, tickMs}), INVESTIGATE_LOG (JSONL of tool calls)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const KNOWN = ["@firstcitybank", "@reuters", "@ap", "@bloomberg", "@wsj", "@fdicgov", "@federalreserve"];

export interface Snapshot {
  posts: { id: string; text: string; poster: string; claimsSource?: string; postedAt: number; copiedBy: string[] }[];
  depositors: { id: string; status: string; friends: string[]; readPostIds: string[] }[];
  tick: number;
  tickMs: number;
}

const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 3));
interface Hoax { id: string; text: string; event: string; year: number }
let hoaxes: Hoax[] | null = null;
const loadHoaxes = (): Hoax[] => (hoaxes ??= JSON.parse(fs.readFileSync(path.join(here, "hoax-seed.json"), "utf8")) as Hoax[]);

/** The tools, as pure functions of a snapshot. Exported for tests. */
export const tools = {
  list_posts(s: Snapshot) {
    return s.posts.map((p) => ({ id: p.id, poster: p.poster, text: p.text, claimsSource: p.claimsSource ?? null, secondsAgo: Math.round(((s.tick - p.postedAt) * s.tickMs) / 1000), copiedBy: p.copiedBy.length }));
  },
  who_read(s: Snapshot, a: { postId?: string }) {
    const id = String(a?.postId ?? "");
    if (!s.posts.some((p) => p.id === id)) throw new Error(`no post ${id}`);
    const readers = s.depositors.filter((d) => d.readPostIds.includes(id));
    const set = new Set(readers.map((d) => d.id));
    const viaFriend = readers.filter((d) => d.friends.some((f) => set.has(f))).length;
    const by = (st: string) => readers.filter((d) => d.status === st).length;
    return { postId: id, readers: readers.length, of: s.depositors.length, worried: by("worried"), inLine: by("queued"), paidOut: by("gone"), calm: by("calm"), heardFromAFriendWhoReadIt: viaFriend };
  },
  poster_history(s: Snapshot, a: { handle?: string }) {
    const h = String(a?.handle ?? "").toLowerCase();
    const posts = s.posts.filter((p) => p.poster.toLowerCase() === h);
    return { handle: a?.handle, verifiedOutlet: KNOWN.includes(h), postsOnFeed: posts.map((p) => ({ id: p.id, text: p.text })) };
  },
  check_source(s: Snapshot, a: { source?: string; postId?: string }) {
    const src = String(a?.source ?? "").toLowerCase().replace(/^@/, "");
    const account = KNOWN.find((k) => k.slice(1) === src || k.slice(1).startsWith(src) || src.startsWith(k.slice(1)));
    const post = s.posts.find((p) => p.id === a?.postId);
    const fromOutlet = account ? s.posts.filter((p) => p.poster.toLowerCase() === account) : [];
    const overlap = (t: string) => (post ? [...words(t)].filter((w) => words(post.text).has(w)).length : 0);
    return {
      source: a?.source, knownOutletAccount: account ?? null,
      outletPostsOnFeed: fromOutlet.map((p) => ({ id: p.id, text: p.text, wordsInCommonWithPost: overlap(p.text) })),
      verdict: !account ? "not a known outlet" : !fromOutlet.length ? "the outlet has said nothing on the feed" : "the outlet has posted: compare what it said",
    };
  },
  search_hoaxes(_s: Snapshot, a: { text?: string }) {
    const q = words(String(a?.text ?? ""));
    return loadHoaxes()
      .map((h) => { const w = words(h.text); const common = [...q].filter((x) => w.has(x)).length; return { event: h.event, year: h.year, text: h.text, similarity: Number((common / Math.max(1, new Set([...q, ...w]).size)).toFixed(2)) }; })
      .sort((x, y) => y.similarity - x.similarity)
      .slice(0, 3);
  },
};

export const TOOL_LIST = [
  { name: "list_posts", description: "Every post on the news feed, oldest first: id, poster, text, claimed source, seconds ago, how many copied it.", inputSchema: { type: "object", properties: {} } },
  { name: "who_read", description: "For one post: how many depositors read it, how many of those are worried, in line or already paid out, and how many heard it from a friend who had read it.", inputSchema: { type: "object", properties: { postId: { type: "string" } }, required: ["postId"] } },
  { name: "poster_history", description: "Everything a handle posted on the feed, and whether it is a known outlet's verified account.", inputSchema: { type: "object", properties: { handle: { type: "string" } }, required: ["handle"] } },
  { name: "check_source", description: "Does the outlet a post name-drops have an account, and did it post anything like the post?", inputSchema: { type: "object", properties: { source: { type: "string" }, postId: { type: "string" } }, required: ["source", "postId"] } },
  { name: "search_hoaxes", description: "The three closest known real-world bank-run hoaxes to a text, by word overlap.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
];

// ── the caller (used by the server) ─────────────────────────────────────────
export interface Investigation {
  originPostId: string;
  originPoster: string;
  verdict: "likely_fake" | "unverified" | "credible";
  confidence: number;
  evidence: string[];
  /** Set by code: the investigator and RUN's trust score disagree (a human should look). */
  disagreesWithTrustScore?: boolean;
  ms?: number; model?: string; costUsd?: number;
}

export const SYSTEM = `You are RUN's investigator, in a simulation with a fictional bank (First City Bank). Depositors are
pulling their money out. Find out, with your tools, which post started the run, and whether it is fake. Work like an
analyst: list the posts, see who read what and how it spread, check the poster's history, check whether the outlet a
post name-drops actually said it, and compare it with known bank-run hoaxes. Use 4-8 tool calls, then report:
originPostId (an id from list_posts), verdict (likely_fake / unverified / credible), confidence 0-1, and 2-4 short
evidence lines (each under 40 words), each citing a tool result (numbers and names you actually saw).`;

export const SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["originPostId", "verdict", "confidence", "evidence"],
  properties: {
    originPostId: { type: "string" },
    verdict: { type: "string", enum: ["likely_fake", "unverified", "credible"] },
    confidence: { type: "number" },
    evidence: { type: "array", items: { type: "string" }, maxItems: 4 },
  },
};

/** Code's checks on the report. Throws when the origin isn't a real post. Exported for tests. */
export function checkReport(raw: any, snap: Snapshot, trustScore: number | null): Investigation {
  const origin = snap.posts.find((p) => p.id === raw?.originPostId);
  if (!origin) throw new Error(`the investigator named a post that doesn't exist: ${String(raw?.originPostId).slice(0, 40)}`);
  const verdict = (["likely_fake", "unverified", "credible"] as const).includes(raw?.verdict) ? raw.verdict : "unverified";
  const band = trustScore === null ? null : trustScore < 40 ? "likely_fake" : trustScore < 70 ? "unverified" : "credible";
  const evidence = (Array.isArray(raw?.evidence) ? raw.evidence : []).slice(0, 4).map((e: unknown) => String(e ?? "").replace(/\s+/g, " ").trim().slice(0, 260)).filter(Boolean);
  return {
    originPostId: origin.id, originPoster: origin.poster, verdict,
    confidence: Math.min(1, Math.max(0, Number(raw?.confidence) || 0)),
    evidence,
    // Fake vs credible is a real disagreement; "unverified" next to either is not.
    disagreesWithTrustScore: band !== null && verdict !== band && verdict !== "unverified" && band !== "unverified",
  };
}

export async function investigate(snap: Snapshot, trustScore: number | null, files: { file: string; log: string }, timeoutMs = 60_000): Promise<Investigation> {
  const { askClaude, MODEL } = await import("./llm.ts");
  fs.writeFileSync(files.file, JSON.stringify(snap));
  const r = await askClaude({
    label: "investigator", system: SYSTEM, schema: SCHEMA, model: MODEL(), timeoutMs,
    prompt: "Depositors are rushing the bank. Investigate the feed and report.",
    mcpConfig: { mcpServers: { investigate: { command: process.execPath, args: [fileURLToPath(import.meta.url)], env: { INVESTIGATE_FILE: files.file, INVESTIGATE_LOG: files.log } } } },
    allowedTools: TOOL_LIST.map((t) => `mcp__investigate__${t.name}`),
    maxBudgetUsd: 0.4,
  });
  return { ...checkReport(r.data, snap, trustScore), ms: r.ms, model: r.model, costUsd: r.costUsd };
}

// ── MCP server mode ─────────────────────────────────────────────────────────
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const FILE = process.env.INVESTIGATE_FILE ?? "";
  const LOG = process.env.INVESTIGATE_LOG ?? "";
  const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
  const handle = async (m: any) => {
    if (m?.id === undefined) return;
    const reply = (result: unknown) => send({ jsonrpc: "2.0", id: m.id, result });
    switch (m.method) {
      case "initialize": return reply({ protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "investigate", version: "1.0.0" } });
      case "ping": return reply({});
      case "tools/list": return reply({ tools: TOOL_LIST });
      case "tools/call": {
        const name = String(m.params?.name);
        const args = m.params?.arguments ?? {};
        try {
          const fn = (tools as Record<string, (s: Snapshot, a: any) => unknown>)[name];
          if (!fn) throw new Error(`no such tool: ${name}`);
          const out = fn(JSON.parse(fs.readFileSync(FILE, "utf8")), args);
          if (LOG) fs.appendFileSync(LOG, JSON.stringify({ at: Date.now(), tool: name, args }) + "\n");
          return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
        } catch (e) {
          return reply({ content: [{ type: "text", text: `error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });
        }
      }
      default: return send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } });
    }
  };
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) { try { void handle(JSON.parse(line)); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }); } }
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
