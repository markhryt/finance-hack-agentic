// Shared contract (copied verbatim from docs/BUILD-PLAN.md). Change only after a decision in status/decisions.md.
export interface Depositor {
  id: string;
  name: string;
  balance: number;
  fear: number; // 0..1
  status: "calm" | "worried" | "queued" | "gone";
  hasPass: boolean;
  isJudge: boolean;
  friends: string[];
  readPostIds: string[];
}

export interface Post {
  id: string;
  text: string;
  poster: string;
  claimsSource?: string;
  postedAt: number;
  copiedBy: string[];
}

export interface Bank {
  cash: number;
  startCash: number;
  rate: number;
  insuredLimit: number;
  message: string;
  credibility: number; // 0..1
  brakeOn: boolean;
  failed: boolean;
}

export interface ArchilTelemetry {
  mode: "live" | "fallback";
  diskId: string;
  branch: string;
  lastCheckpoint: string;
  sandboxesKilled: number;
  decisionsLost: number;
  lastFuturesMedianMs?: number;
  lastFuturesP95Ms?: number;
}

export interface World {
  tick: number;
  seed: number;
  runId: string;
  phase: "idle" | "panic" | "tracing" | "futures" | "defending" | "saved" | "rewinding" | "dead";
  bank: Bank;
  depositors: Depositor[];
  posts: Post[];
  safety: boolean;
  archil: ArchilTelemetry;
}

// Known event kinds. The server and screen also pass through kinds they do not know (the real sim emits `join`,
// `withdraw_request`, `lie_exposed`, `liquidity_action`), so `Event.kind` accepts any string.
export type KnownEventKind =
  | "withdrawal"
  | "post"
  | "spike"
  | "trace"
  | "trust"
  | "futures_start"
  | "future_done"
  | "futures_complete"
  | "blocked"
  | "recall"
  | "brake"
  | "archil_diff"
  | "archil_kill"
  | "rewind"
  | "bank_failed"
  | "join"
  | "withdraw_request"
  | "lie_exposed"
  | "liquidity_action";

export interface Event {
  tick: number;
  kind: KnownEventKind | (string & {});
  data: Record<string, unknown>;
}

// Payload shapes (additive; field names follow archil/CONTRACT.md sections 3 and 3b). `Event.data` stays loose on
// the wire: these document what each kind carries, and every field beyond the first listed is optional for readers.
export interface PostData { id?: string; text: string; poster: string; isJudge?: boolean }
export interface SpikeEventData { phase?: World["phase"]; withdrawalRatio?: number; detected?: boolean; reason?: string; [k: string]: unknown }
export interface RecallData { passHolders: number; count?: number }
export interface BlockedData { claim: string; reason: string; draft?: string; rewritten?: string; rewrite?: string; rule?: string; trustScore?: number }
export interface WithdrawalData { id: string; name: string; amount: number }
export interface FutureCell { index: number; move: string; moveId: string; world: number; scenario: string; source?: string }
export interface FuturesStartData { total: number; cells?: FutureCell[]; mode: ArchilTelemetry["mode"] }
export interface FutureDoneData extends Partial<FutureCell> {
  index: number; move: string; world: number; ms: number; survived: boolean;
  cashLeftPct?: number; keptPct?: number; failedAtTick?: number | null; wallMs?: number; error?: string; mode: ArchilTelemetry["mode"];
}
export interface FuturesCompleteData {
  winner: string; winnerId?: string; survivedByMove?: Record<string, number>;
  medianMs: number; p95Ms: number; totalMs?: number; ok?: number; mode: ArchilTelemetry["mode"];
  results?: { id: string; label: string; survived: number; worlds: number; cashPct: number; keptPct?: number }[];
  winnerPlan?: unknown | null; winnerSurvived?: number;
}
// `trace`: Patient Zero. `links` are the red outbreak lines (depositor -> post they read, or depositor -> friend who did).
export interface TraceData {
  postId: string; poster: string; text: string; claimsSource?: string;
  panicked: number; readIt: number; viaFriend: number; share: number; copiedBy: string[];
  links: { from: string; to: string; via: "read" | "friend" }[]; reason: string;
}
// `trust`: score 0-100 (< 30 LIKELY FAKE, < 60 UNVERIFIED, else PLAUSIBLE), reasons most damning first.
export interface TrustData {
  postId: string; score: number; verdict: "LIKELY FAKE" | "UNVERIFIED" | "PLAUSIBLE";
  factors: { label: string; delta: number; detail: string }[];
}

// WebSocket messages
export type ServerMsg =
  | { t: "state"; world: World }
  | { t: "event"; event: Event }
  | { t: "you"; id: string; token?: string } // token: the phone's stable token, echoed so it can store it
  // Operator-only acknowledgement of a beat: never sent to phones.
  | { t: "beat"; name: OpMsg["t"]; status: "running" | "done" | "failed"; ms?: number; error?: string }
  | { t: "notice"; text: string }; // short message for one phone (rate limited, bank full, ...)

export type PhoneMsg =
  | { t: "join"; name: string; hasPass: boolean; token?: string } // token: stable per phone, so reconnects reuse the same depositor
  | { t: "withdraw" }
  | { t: "headline"; text: string };

export type OpMsg =
  | { t: "shock"; text?: string }
  | { t: "run_futures" }
  | { t: "trigger_blocked" }
  | { t: "apply_defense" }
  | { t: "show_diff" }
  | { t: "kill_sandbox" }
  | { t: "rewind"; safetyOn: boolean }
  | { t: "reset"; seed?: number }
  | { t: "autoplay"; on: boolean }
  | { t: "add_test_customers"; n?: number };
