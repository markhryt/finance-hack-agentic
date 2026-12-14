# RUN

**The bank's AI bodyguard against fake-news stampedes — powered by Archil.**

> Research shows one 30-word fake headline can make every AI trading agent sell at once. The next bank run won't start with panic — it'll start with a lie. RUN lives on a shared Archil disk, traces the lie, forks **20 real parallel Archil futures** to pick the winning defense, blocks dishonest statements, survives having its own sandbox killed live, and rewinds via an Archil branch to prove what happens without it.

Built at the **Agentic Finance Hack** (tokens&, NYC, Dec 5 2026). Theme: *agents bold enough to act, safe enough to trust.*

---

## 1. The problem

Millions of people now let AI agents manage their money. Those agents **read the same news feeds and run on the same few AI models**. So one fake headline doesn't fool one person — it fools **all the agents at the same second**, and they all pull money out at once.

- **Banks can't respond that fast.** A human statement takes hours; an agent stampede takes minutes.
- **Safety systems were built for humans.** In research simulations, the stock exchange's emergency pause never triggered during an agent stampede.
- **The "fast" answer is a lie.** "All deposits are guaranteed" calms people briefly, then collapses trust and triggers a fatal second run.
- **Banks can't tell good agents from bad ones**, so today they just block all of them.

---

## 2. Why this is real now (checked evidence)

| Evidence | What it says | Source |
|---|---|---|
| **Fed Governor Michael Barr, Nov 16 2026** | AI agents could "autonomously move funds at high speed, potentially accelerating runs that unfold in minutes"; big banks have seen AI agents in retail accounts without verified authenticity or consent | [Bloomberg Law](https://news.bloomberglaw.com/banking-law/feds-barr-says-ai-agents-could-fuel-future-bank-runs), [CoinDesk](https://www.coindesk.com/business/2026/11/17/fed-governor-michael-barr-warns-ai-agents-could-trigger-bank-runs-in-minutes), [American Banker](https://www.americanbanker.com/external-article/fed-s-barr-says-ai-agents-could-fuel-future-bank-runs) |
| **"Trading Agents or Market Crashers?"** (Wang & Saxena, Sep 2026) | One fake headline crashed a simulated market in **all runs with 400 simulated traders** (policies measured from three LLMs). The exchange's pause **started in no headline run**. Halts and loss limits **outside the model**, and checking the claim against a source, removed the crash. | [arXiv 2609.19705](https://arxiv.org/abs/2609.19705) |
| **"Fake News, Real Crashes"** (Oct 2026) | Fabricated news fooled agents 62% of the time; **two 30-word templates worked 100%** on all 15 stocks. Removing the named source **or** the "BREAKING" tag dropped success **from 100% to 0%** (one GPT-4o-mini test agent). | [arXiv 2610.26438](https://arxiv.org/abs/2610.26438) |
| **US banks blocking AI agents** (Oct–Nov 2026) | Citi restricts agents (FT); JPMorgan and Schwab block them; banks updated terms shifting liability to customers | [FT](https://x.com/FT/status/2111111006105571811), [Bloomberg](https://x.com/business/status/2123797302988996815) |
| **Arizona criminal probe** (Nov 18 2026) | Arizona AG opened a criminal investigation into OpenAI and other AI companies over "apparent infiltration of banks by rogue AI agents" | [Reuters](https://x.com/Reuters/status/2123273836049146166) |
| **23/5 trading starts Dec 6 2026, 9 PM ET** | Nasdaq and NYSE Arca trade overnight, so a panic can start at 3 AM with nobody on duty | [Sidley](https://www.sidley.com/en/insights/newsupdates/2026/12/235-trading-begins-december-6-a-reminder-for-nasdaq-and-new-york-stock-exchangelisted-companies), [Kiplinger](https://www.kiplinger.com/investing/23-5-trading-what-to-know) |
| **Today (Dec 5)** | A false "Satoshi's wallets moved" story went viral before Arkham debunked it | [Kobeissi Letter](https://x.com/KobeissiLetter/status/2129196708949012564) |
| **Speed of real runs** | SVB lost ~$42B in one day in March 2023 via phones — and that was humans, not agents | public record |

---

## 3. The Live 3D Demo

*First City Bank is a fictional bank used for this demo. No real bank is accused of anything.*

1. **QR Join:** Judges scan a QR code on `/join`, pick a name and Verified Pass toggle, and watch their named AI agent walk onto a stylized 3D bank street in front of **First City Bank's** glowing glass vault.
2. **Fake-Headline Attack:** A judge fires a 30-word fake headline. It slams onto the breaking-news ticker; agents turn neon red, queue at the door, and drain cash out of the shrinking vault.
3. **Patient Zero + Trust Score:** Red outbreak arcs trace the crowd back to Post #7 while the Trust Score card counts down to `4/100`.
4. **20 Real Archil Futures:** The camera pulls back into a **5×4 grid of 20 mini-banks** running in parallel on Archil, each displaying live measured ms. Dying futures go dark; **`Recall + Brake`** glows emerald (`4/4 survived`), while the `"Lie"` row collapses.
5. **Honesty Gate:** A false `"ALL DEPOSITS GUARANTEED!"` draft gets slammed with a red **`BLOCKED`** stamp and rewritten to match real balance-sheet numbers.
6. **Recall Wave + Brake Gate:** A green shockwave calms Pass-holding agents while a physical plain-code Brake barrier drops at the door.
7. **Live Archil Diff:** A forensics drawer displays the real `archil diff` of what the winning defense changed on disk.
8. **Kill the Bodyguard:** Kill RUN's live Archil sandbox mid-incident — a replacement attaches to the same shared Archil disk immediately (`Sandboxes killed: 1 · Decisions lost: 0`).
9. **Archil Rewind → Lights Out:** Branch from the pre-headline Archil checkpoint, flip **RUN OFF**, and replay the exact same headline — the vault hits `$0` and the bank's lights shut off.

---

## 4. How We Use Archil (Core Architecture)

Archil isn't a logging sidecar — **Archil IS the bank's state and simulation runtime**:

- **Shared Archil Disk:** Bank balances, depositor accounts, news feed, and decision logs live as files on one shared Archil disk.
- **Real Checkpoints:** Snapshots taken before the headline, before the brake, and after the brake (uniquely named per run).
- **20 Real Parallel Futures:** 5 candidate bank moves × 4 world scenarios run simultaneously as 20 real parallel Archil `disk.exec` runs (microVMs on one disk) — with real measured latency streamed directly onto the 3D futures grid.
- **Real Archil Diff:** `GET /api/disks/{id}/checkpoints/{from}/diff/{to}?branch=` comparing pre-brake vs post-brake on the same branch, rendered live on screen.
- **Stateless Kill-and-Resume:** Killing RUN's sandbox loses zero state because the Archil disk is the single source of truth.
- **Real Rewind Branch:** `disk.createBranch({ fromCheckpoint })` restores the exact pre-headline state onto a new branch for the RUN-off replay.

### What we learned about Archil
Measured by p2 on our real team disk (`aws-us-east-1`) from a Coder workspace, on Archil workspace `RUN`, which is on the **Free plan** (5 concurrent sandboxes, 1,000 exec calls, 1 sandbox-hour; [`archil/PLAN.md`](archil/PLAN.md) line 28, [`archil/LEARNED.md`](archil/LEARNED.md) item 9). The spike numbers are one run (n=1), Dec 5 around 12:47 PM: raw output in [`archil/MEASURED.json`](archil/MEASURED.json), re-run with `cd archil && npm run spike`. The full-engine numbers come from p2's harness and end-to-end runs the same day (no raw logs committed): the ranges are in [`archil/LEARNED.md`](archil/LEARNED.md) ("Measured" table) and the per-run figures in [`archil/CONTRACT.md`](archil/CONTRACT.md) §6 (harness ~13:00, end-to-end ~13:10, latest ~13:45). These are our numbers, not Archil's marketing numbers.

| Test / Primitive | Measured | Notes & Surprises |
|---|---|---|
| Disk creation & mount | *(not measured)* | |
| Single serverless exec | ~110 ms (38 ms queue + 72 ms run) | From an earlier ad hoc check, not in `MEASURED.json` (the fastest exec in the 20-run batch was 136 ms). The `archil` CLI is preinstalled in the exec microVM |
| 20 parallel futures (`disk.exec` × 20) | all 20 in 1.75 s; median 298 ms, max 1.74 s | One slow tail run (~1.7 s) while the rest took ~0.3 s, so each result is streamed as it lands. With n=20, p95 equals the max (1,744 ms). The payload was a tiny file write, not the real `runFast` |
| 20 futures, full engine (real `runFast` payload, hedged) | Whole grid 1.55 / 1.56 / 2.05 / 2.85 s over 4 full demo runs; per-run median 300–460 ms, p95 0.9–2.0 s | `LEARNED.md` "Measured" table. Per-run figures in `CONTRACT.md` §6: harness ~13:00 median 461 ms, p95 2,033 ms, grid 2.05 s; end-to-end ~13:10 grid 2.8 s (6 hedged); latest ~13:45 grid 1.56 s (2 hedged), median 337 ms |
| Long tail and hedging | Worst single run without hedging: 10.4 s (others ~0.4 s). With hedging the worst whole grid was 2.85 s | `LEARNED.md` "Measured" table and surprise 3; `CONTRACT.md` §7. If a future is not back after `HEDGE_MS` (1,200 ms, `ARCHIL_HEDGE_MS`, [`archil/futures.ts`](archil/futures.ts)), a second identical run starts and the first answer wins. Both are real Archil runs, at the cost of a few extra exec calls |
| Checkpoint create | 15–20 ms (inside an exec; the exec around it ~135 ms) | No mount or long-lived sandbox needed: the CLI runs inside the exec |
| Branch from checkpoint (Rewind) | 11 ms (`disk.createBranch`; `MEASURED.json`, `branch.branchMs`). Full engine: branch 11–31 ms, whole rewind (branch + read bank back) 275–418 ms over 5 runs | Docs call branches CLI-only; SDK v1.19.0 has it. Branch names must be unique and cannot be deleted. Sources: `LEARNED.md` "Measured" table; `CONTRACT.md` §6 (branch 14 ms ~13:00, 12 ms and 418 ms total ~13:45, 276 ms end-to-end ~13:10) |
| Same-branch checkpoint diff | 616 ms including 2 × `503 checkpoint_not_flushed` retries (`MEASURED.json`, `diff.wallMs`). Full engine: 77–616 ms over 5 runs | Metadata only (sizes, modes). File contents come from S3 `?versionId=<checkpoint>`. Full-engine sources: `LEARNED.md` "Measured" table; `CONTRACT.md` §6 (345 ms harness ~13:00, 348 ms end-to-end ~13:10) |
| Read state at a checkpoint / from a branch | 16 ms / 327 ms (first read) | S3 `GET /{disk}/{key}?versionId=<cp>` and `GET /{disk}.{branch}/{key}` |
| Kill and replace the RUN sandbox | `stop()` 2.5 s, `delete()` 14 ms; replacement created and answering its first command in 506 ms, state read back identical | About 3.1 s from stop to a working replacement (stop 2.5 s + delete + 0.5 s boot). This is a graceful `stop()`, not a SIGKILL. "0 decisions lost" means the state read back from the disk matches. Full engine: kill to replacement answering 475–511 ms over 3 runs, 0 decisions lost (recounted inside the new sandbox; 1/1 at ~13:00, 5/5 at ~13:45), because the replacement boots in parallel and we do not wait for `stop()`. Sources: `LEARNED.md` "Measured" table; `CONTRACT.md` §6 |
| Plan limits | Free plan: 5 concurrent sandboxes, 1,000 exec calls, 1 sandbox-hour | One full demo run is about 24–30 exec calls: `CONTRACT.md` §6 says ~24 (harness) and `LEARNED.md` says 25–30; the spike used 21 (`MEASURED.json`, `execCallsUsed`). We budget ~25, so 1,000 calls is roughly 33–40 runs (our arithmetic). Needs an upgrade before heavy rehearsal |

**Edge cases** (sources: `archil/LEARNED.md` surprises 3, 4, 9; `archil/CONTRACT.md` §7):
- **`503 checkpoint_not_flushed`:** a diff right after a checkpoint returns it for ~0.5 s. We retry every 250 ms, which is why the slow diffs take up to 616 ms.
- **Long tail:** most futures take ~0.3–0.5 s, a few take 2–10 s (one took 10.4 s). Hedging at `HEDGE_MS` fixes the whole-grid time, not the single slow exec, and each hedge spends one more exec call.
- **Plan limits:** the Free plan's 1,000 exec calls and 1 sandbox-hour cap rehearsals, and it allows 5 concurrent sandboxes (the 20 futures are serverless execs, not sandboxes).

---

## 5. Architecture

```
 Judges' phones (/join) ──join / headline / withdraw──▶ SERVER (Node 22 + TS, WS) ──state + events──▶ 3D BIG SCREEN (/screen, R3F)
                                                           │
                             THIN SIM (deterministic) ◀────┼────▶ ARCHIL ENGINE
                             40+ agents, panic rules,      │      Shared disk, checkpoints,
                             tuned demo beats              │      20 real parallel futures,
                                                           │      real diff, live kill test,
                                                           │      rewind branch
```

### The agents: they do the work, code keeps them honest

Eight Claude agents in six roles work every incident, each with its own tools. None of them can touch the bank directly: every
action goes through code that checks it. `npm run agents` in `server/` turns them all on.

| Agent | What it does, with what tools | What code still decides |
|---|---|---|
| **Red team** | Writes the follow-up attacks the futures (and, with copycats on, the live feed) will face | Moderation; same attacks for every plan |
| **Investigator** | Digs through the feed: who read what, the poster's history, whether the claimed outlet said it, known hoaxes | The origin must be a real post; flags disagreement with the trust score |
| **Defense agent** | Works in the War Room: tests each draft in the real simulator in all 4 futures, revises, submits its best 3 | Clamps every number; the Honesty Gate refuses overpromises; the real futures pick the winner |
| **Incident commander** | Runs the response itself: watches the incident, waits for the plans, fires the beats, says why on screen | Only 4 beats, once each, in order; never with RUN off; reset and rewind stay human |
| **3 depositor agents** | Decide whether to withdraw, through an MCP "Bank Door": news, account, signed statement, withdraw | The Brake applies to their withdrawals like anyone's |
| **Incident reporter** | Writes the report and one lesson for next time; the lesson goes into the defense agent's memory | Every number must match the incident's facts, or a template is used |

**One hands-off run (real Claude, nobody at the controls after the headline):**

```
  0.0 s  fake headline lands
  5 s    investigator starts: list_posts → who_read → poster_history → search_hoaxes → check_source
  7 s    defense agent enters the War Room; first look: no red-team or investigator findings yet
 10 s    red team's first copycat hits the live feed ("…seizure planned Friday…")
 12.6 s  investigator: started by @newsflash_24, likely fake (88%): "Reuters' only post says liquidity is normal"
 16.6 s  defense agent looks again: red-team headlines and investigator findings are in; keeps testing
 26 s    defense agent submits 3 plans, each citing its tests ("4/4, kept 95% vs the playbook's 94%")
 28 s    commander: run_futures: "24 in line, cash down to 73%, trust score 14 (likely fake)"
 30-33 s commander: BLOCKED stamp → apply the futures' winner → Archil diff, each with its reason on screen
 35 s    depositor agents verify the bank's signed statement and stay
 51 s    incident report: written by Claude, every number fact-checked; the lesson saved to memory
```

**Measured, not claimed** (details in [`docs/AGENTIC.md`](docs/AGENTIC.md)):
- The defense agent's plans beat the bank's playbook in every eval incident (95-96% of the bank kept vs 88-95%).
- The War Room's tested plans beat its own one-shot answers 3/3, by about 1 point, at 3x the cost. The real gain is
  that every plan is backed by a measured test, and the agent adapts when the rules change.
- The Honesty Gate refused every overpromising plan, and the eval caught and fixed two gaps in it.
- The Claude depositor agents never stampede on a lie, even with $400k uninsured: they judge the rumor. Give them
  one tool that shows the run itself (`line_trend`), with no change to the prompt, and they leave. A $400k agent's
  withdrawal failed the bank in 36 s even with RUN on. The AI stampede is real, it comes from watching the run, not
  from believing the lie, and it means the defense has to land in seconds.

Every LLM call goes through the Claude Code harness (`claude -p`, JSON schema, MCP tools), with a dollar cap per
call, and every agent falls back to the playbook when it is off, slow or wrong.

---

## 6. Tools Used

| Tool | Role in RUN |
|---|---|
| **Archil** *(Primary)* | Shared bank disk, checkpoints, 20 real parallel futures, real diff, live sandbox kill-and-resume, rewind branch |
| **React Three Fiber / Three.js** | Cinema-grade 3D bank street, glowing shrinking vault, outbreak arcs, 5×4 futures grid, lights-out finale |
| **Node.js + TypeScript + WebSockets** | Real-time state broadcast, phone `/join` app, and `/op` Demo Director console |
| **Coder** | Every teammate built in their own Coder workspace (for example `RUN` and `mark-p2`), and our coding agents (Coder Agents, Claude Code) ran inside those workspaces. Archil sandboxes isolate the runtime; Coder workspaces isolate the people and agents building it. We do not claim Coder's Agent Firewall or AI Gateway (paid add-ons we have not used), and RUN's runtime isolation is Archil's, not Coder's |
| **Claude (via Claude Code, headless)** | Defense agent, red-team agent, three depositor agents with MCP tools ([`docs/AGENTIC.md`](docs/AGENTIC.md)) |
| **You.com / Optional Sponsors** | *(Listed accurately based on what ships in the final build)* |

---

## 7. Run it

```sh
cd screen && npm install && npm run build     # builds screen/dist, which the server serves at /screen
cd ../server && npm install
OP_KEY=<secret> PUBLIC_URL=https://<public-demo-url> npm start
```
- Pages: `/screen` (big screen), `/join` (phones), `/op?key=<secret>` (operator), `/qr.svg` (QR for `<PUBLIC_URL>/join`), `/health`.
- Env: `PORT` (default 8080), `OP_KEY` (set it: otherwise anyone with the URL can drive `/op`), `PUBLIC_URL`, `ARCHIL=off` (emergency fallback: the on-screen Archil numbers are then NOT measured and are labelled FALLBACK).
- Archil: `ARCHIL_API_KEY` and `ARCHIL_REGION=aws-us-east-1` in `.env` (gitignored).
- Agents: need the `claude` CLI logged in (`CLAUDE_BIN`, `CLAUDE_CONFIG_DIR` to pick it); `AGENT=off` runs without them. See `docs/AGENTIC.md`.
- `/screen` only shows live data with `?ws=wss://<host>/ws?role=screen`; without it the screen runs its built-in mock.

---

## 8. Docs

- `docs/AGENTIC.md`: the agents (design, settings, evals, findings)
- `START-HERE.md`: master demo-first plan
- `docs/BUILD-PLAN.md`: step-by-step build plan
- `docs/TEAM-SPLIT.md`: role breakdown
- `docs/research/round5-archil/ARCHIL-WIN.md`: Archil integration blueprint
- `docs/research/round7-findings/FINDINGS.md`: Archil + Coder audit (plan corrections, fact-check, ops notes)
- `docs/research/round8-archil-coder-audit/AUDIT.md`: docs-vs-measured reconciliation, stage-risk pre-mortem, Coder claims we can and cannot back
- `archil/PLAN.md`, `archil/MEASURED.json`: the measured Archil numbers behind the table above
- `docs/research/`: background research & citations
