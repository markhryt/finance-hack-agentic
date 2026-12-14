# RUN's agents

RUN used to be all rules: a fixed spike, trace and trust pipeline, five hand-written moves, and a winner that was
picked in advance. Now Claude agents propose and plain code decides. In the hackathon's words: bold enough to act,
safe enough to trust.

```
 headline lands ─▶ red team (Claude) writes the follow-up attacks the futures will face
 RUN's trust    ─▶ defense agent (Claude) works in the War Room: tests drafts in the sim, revises, submits 3 plans
                   └▶ code clamps every number, and the Honesty Gate refuses any plan whose statements overpromise
 run_futures    ─▶ [Do nothing, Recall + Brake, AI plan 1-3] × 4 worlds, run as 20 Archil execs
 futures done   ─▶ code picks the winner: most worlds survived, then most of the bank kept
 apply_defense  ─▶ the server applies exactly the winning plan; the bank's statement is signed (Ed25519)
 afterwards     ─▶ Claude writes an incident report; code checks every number in it against the facts
                   └▶ the incident and the report's lesson go into memory and shape the next incident's plans
 throughout     ─▶ 3 depositor agents (Claude Code + an MCP "Bank Door") decide whether to withdraw
```

Every step has a fallback. If the agents are off, a call is slow or an answer is bad, the five playbook moves run as
before, and the screen says so (`agent_status`).

## How the LLM calls work

Every call goes through the **Claude Code harness**, run headless (`agent/llm.ts`):
`claude -p --output-format json --json-schema … --tools "" --strict-mcp-config --setting-sources ""`, in an empty
temp folder. The repo holds no API key: the CLI uses the machine's Claude Code login. The JSON schema is enforced by
the CLI, which returns `structured_output`. A short call takes 3-7 s.

| Agent | File | Model (default) | Tools |
|---|---|---|---|
| Defense agent | `agent/planner.ts` | sonnet (`AGENT_MODEL`) | MCP War Room (`agent/war-room.ts`): get_situation, test_plan, check_statement |
| Red team | `agent/redteam.ts` | sonnet (`AGENT_MODEL`) | none: returns headlines as JSON |
| Investigator | `agent/investigator.ts` | sonnet (`AGENT_MODEL`) | MCP over a feed snapshot: list_posts, who_read, poster_history, check_source, search_hoaxes |
| Incident commander (`COMMANDER=on`) | `server/src/commander.ts` | sonnet (`AGENT_MODEL`) | MCP incident command (`agent/commander-tools.ts`): get_status, wait_for, run_beat |
| Incident reporter | `agent/reporter.ts` | haiku (`AGENT_FAST_MODEL`) | none: returns a summary and a lesson |
| Depositor agents ×3 | `server/src/door.ts` | haiku, sonnet, opus (`DEPOSITOR_MODELS`) | MCP Bank Door (`agent/bank-door.ts`) |

## What each part does

- **Hand-offs between agents.** The agents share findings as they arrive. The investigator's origin, verdict and
  evidence and the red team's headlines both land in the War Room's incident file. The defense agent's
  `get_situation` shows them, and `test_plan` tests against the red team's headlines. The commander sees everything
  in `get_status`, and the incident report includes the investigator's verdict. In a live showcase run the defense
  agent's first look (7 s) had neither; it looked again at 17 s and had both before it submitted.
- **Showcase mode**: `npm run agents` in `server/` (`AGENTS_SHOWCASE=on`) turns everything on: commander,
  copycats, War Room, investigator, depositor agents. Explicit settings still win.
- **The investigator** (`agent/investigator.ts`). When RUN's Patient Zero trace fires, a Claude agent works the
  rumor like an analyst, over a snapshot of the feed and the street. It lists the posts, sees who read what and how it
  spread through friends, checks the poster's history, checks whether the outlet a post name-drops actually said it,
  and compares the post with 21 known bank-run hoaxes. It reports the origin post, a verdict (likely fake /
  unverified / credible), a confidence and 2-4 evidence lines. Code checks it: the origin must be a real post (else the
  report is refused), confidence and evidence are capped, and a verdict that contradicts RUN's rule-based trust score
  (fake vs credible) is flagged on screen for a human. It is advice: it never changes the trust score or the defense.
  The commander sees it in `get_status`. Live: 6 tool calls in 7 s ($0.02), origin `@newsflash_24`, likely fake
  (0.85). Its evidence included "Reuters' only post says regional liquidity ratios remain normal and shares 0 words
  with post-7". `INVESTIGATOR=off` turns it off.
- **The incident commander** (`server/src/commander.ts`, `COMMANDER=on`). Nobody has to click the response beats:
  1.5 s after a headline lands, a Claude agent takes command with three tools. `get_status` shows the bank, the
  crowd, RUN's findings, the defense agent's progress and the futures. `wait_for` blocks until something happens
  (the defense agent's plans, the futures). `run_beat` fires run_futures, trigger_blocked, apply_defense or
  show_diff, with a reason that goes on screen. The commander decides when; code decides what it may do. The rules
  are enforced in the server, not the prompt: only those four beats, each once per incident; the BLOCKED stamp and
  the defense only after the futures report; the diff only after the defense; never with RUN off, after the bank
  failed or once the world was reset or rewound. The defense applied is still the futures' winner, picked by code.
  Reset, rewind and the kill test stay with the humans. Capped at $0.75 and 3 minutes per incident. Live run, with
  nobody at the controls after the headline: the commander waited for the War Room's plans (23 s), then fired all four
  beats in 7 s, each with a reason citing live numbers ("25 in line, cash down to 57%, trust score 14 (likely fake).
  Testing 3 defense plans in 20 futures now."). The defense landed 27 s after the headline, and the bank survived.
- **The War Room** (`agent/war-room.ts`). The defense agent doesn't answer in one shot; it does the work. It reads the
  incident (`get_situation`), drafts plans and runs each one through the bank's real simulator in all four futures
  (`test_plan`), against the red team's headlines once they're in, next to the playbook's numbers to beat. It checks
  statements against the Honesty Gate (`check_statement`), revises from what the numbers say, and submits its 3 best,
  with a rationale citing the tests. Every tool call is streamed to the screen ("War Room: 11 drafts tested"). The
  War Room changes nothing about the guardrails: what it submits is vetted by code, run as the real futures, and the
  code picks the winner. Capped at $0.50 a call (`--max-budget-usd`). `PLANNER_TOOLS=off` goes back to one shot.
  In a live run, over 11 tests in 26 s ($0.08) the agent found that, with rate rises now charged, smaller rises keep
  more of the bank. It walked the rise down from +3 points to +0.25 (kept 95% → 99%), and the futures confirmed it.

- **Plans** (`sim/src/futures.ts`). `runFast` takes a `DefensePlan`, a list of actions the sim already knows:
  brake, recall, message, raise_rate, borrow_fed, sell_assets. The five old moves are now `PLAYBOOK` plans and give
  exactly the same futures as before (tested). A plan can't borrow from the Fed in the `fed_slow` world.
- **Scoring**. A tie on worlds survived is broken by `keptPct`: cash plus other assets minus Fed loans, against the
  same before the move. A fire sale loses its 25% haircut and a loan counts for nothing. Before this, the agent won
  by piling up cash (borrow plus sell) and scored "109% cash". A rate rise is charged a year of the extra interest on
  the deposits left.
- **Vetting** (`agent/planner.ts` `vet`). Numbers are clamped (brake 1-5 per tick, rate +0.25-5, borrow ≤ $150k,
  sell ≤ $300k), texts are capped, and unknown actions are dropped. Every public text goes through `honestyGate`. A
  refused plan is shown on screen, and its statement becomes the BLOCKED beat in place of the canned claim.
- **Red team**. Its headlines replace the canned `rumor_worse` and `second_headline` follow-ups, the same way for
  every column. They pass server moderation first and are scored by RUN's own trust score on screen.
- **Applying the winner** (`server/src/beats.ts` `apply_defense`). The plan comes from the server's own list of
  what was tested, never from an echoed payload. If no futures result was measured (the stand-in engine), the
  playbook default runs and no agent plan is credited.
- **Signed statements** (`agent/attest.ts`). After the defense, `bank.message` is signed. The record rides
  `world.attestation` onto the Archil disk, so it shows in the checkpoint diff. Agents verify it against the
  published key (`/agent-door/key`). `BANK_SIGNING_KEY` (PKCS#8 PEM) keeps the key across restarts.
- **Depositor agents** (`server/src/door.ts`, `agent/bank-door.ts`). Three seated depositors (`agent: true`) don't
  follow the fear formula: only their own `withdraw` call queues them. Each takes a turn 3 s after a headline (with
  RUN on or off) and again after the defense. Ava and Zoe have every tool. Max has only `read_news` and `withdraw`,
  like the news-only agents in the research. The door API is token-checked and refuses tools an agent wasn't given.
- **Copycats** (`server/src/copycats.ts`, `COPYCATS=on`). The red team's two follow-ups also land on the live feed,
  9 s and 16 s after the headline (`COPYCAT_DELAYS_MS`). The crowd reads them, and the depositor agents take another
  look. Once a defense that keeps recalling is applied, each new copycat is recalled 0.5 s after it lands, the same
  rule the futures use. The RUN-off replay lands the same copycats at the same times, with nobody to recall them. The
  screen lists them in the Agents panel ("on the feed" / "recalled"), not in the headline banner. Off by default
  because it changes the demo's pacing.
- **Incident report** (`agent/reporter.ts`). 10 s after the defense is signed (`REPORT_DELAY_MS`), so the depositor
  agents have had their second look, Claude gets the incident's facts as JSON: headline, trust score, red-team
  headlines, every tested plan's result, what was applied, what was refused, what each depositor agent decided. It
  writes a 2-3 sentence summary and one concrete lesson. Code checks every number in the report against the facts
  (plus counts read off them, "out of 100" and the $250,000 limit). A report with any other number is refused, and a
  template written by code is shown instead; the same template covers AGENT=off and failures. A checked lesson is saved
  to `.run-memory/lessons.jsonl`, and the last 3 go into the defense agent's prompt. Example from a live run:
  "Doing nothing survived only 1/4 futures and kept 60% of the bank, while Rate Then Facts kept 93%, edging the
  Recall + Brake playbook's 91%."
- **Memory** (`agent/incidents.ts`). This is one JSONL line per incident in `.run-memory/` (gitignored). The last 5
  go into the planner prompt.

## Settings

| Env | Default | |
|---|---|---|
| `AGENT` | on | `off` turns off every LLM call (the playbook runs) |
| `CLAUDE_BIN` | `claude` on PATH | the CLI to run |
| `CLAUDE_CONFIG_DIR` | the CLI's default | which Claude Code account (set in `.env` for this machine) |
| `AGENT_MODEL` / `DEPOSITOR_MODELS` | sonnet / haiku,sonnet,opus | |
| `INVESTIGATOR` | on | `off`: no investigator agent |
| `COMMANDER` | off | `on`: the incident commander runs the response beats itself |
| `PLANNER_TOOLS` | on | `off`: the defense agent answers in one shot, without the War Room |
| `AGENT_WAIT_MS` | 40000 (12000 one-shot) | how long `run_futures` waits for an agent that is still thinking |
| `DEPOSITOR_AGENTS` | on | `off` keeps the LLM depositors off the street |
| `DEPOSITOR_DELAY_MS` | 3000 | how long after a headline the depositors look |
| `RUN_MEMORY_DIR` | `.run-memory/` | |
| `DOOR_TREND` | off | `on`: Ava and Zoe get line_trend (the run itself, over time) |
| `DEPOSITOR_UNINSURED` | off | `on`: Max holds $300k and Zoe $400k, above the insured limit (the SVB experiment) |
| `DOOR_FEED` | full | `rumors`: read_news leaves out posts from known outlets (an experiment) |
| `REPORT_DELAY_MS` | 10000 | how long after the defense the incident report is written |
| `COPYCATS` / `COPYCAT_DELAYS_MS` | off / 9000,16000 | the red team's headlines on the live feed |

Tests never reach a model. The harness sets `AGENT=off` and a temp memory folder, and the agent tests use
`agent/fixtures/fake-claude.mjs` as `CLAUDE_BIN`.

## Evals: `node agent/eval.ts [--llm --n 3]`

Measured on Dec 13 with sonnet, 3 incidents (seeds 1, 7, 42), local sim:

- The defense agent beat the playbook in 3 of 3 incidents. Each time it kept 97-98% of the bank against the
  playbook's 88-95%, and survived 4/4 worlds both ways.
- 9 of 9 agent plans passed the Honesty Gate.
- RUN's trust score flagged 9 of 9 red-team headlines.
- The trust score (rules only) flags 12 of 21 known bank-run hoaxes and clears 4 of 4 plain headlines.
- The eval found two gate misses ("zero risk", and "$5,000,000" parsed as $5,000). Both are fixed: the gate now
  blocks 6 of 6 dishonest statements and lets 4 of 4 honest ones through.

One-shot vs War Room (`node agent/eval.ts --compare --n 3`): same worlds, same red-team headlines, same futures.

| | best plan kept (avg) | beat the playbook | time | cost per incident |
|---|---|---|---|---|
| One-shot planner | 95% | 3/3 | 8 s | $0.021 |
| War Room (≈6 tests each) | 96% | 3/3 | 19 s | $0.059 |

The War Room's plan was better in 3 of 3 incidents, by about 1 point of the bank each time. So the work does pay off,
but only a little, because both already survive all four worlds and the sim leaves little room above that. The War
Room's bigger value is that its rationale cites measured results instead of guesses, and that it adapts when the
rules change: after rate rises were charged, it found the small-rise optimum by testing, not by being told.

## Findings worth knowing

1. **The Claude depositors don't stampede.** In every live run, all three stayed, including Max (news only) and
   including the RUN-off replay, where the bank failed around them. They saw the headline as unsourced and
   contradicted by the other posts. That's the opposite of the pitch's "every AI agent sells at once" for this
   headline and these models. The research used GPT-4o-mini trading agents. The prompts were not tuned to force a
   panic. Copycats (`COPYCATS=on`) didn't change that: three alarming copycats in a row, with and without RUN, and all
   three agents still stayed, while the bank failed around them in the RUN-off replay. They kept pointing out the
   posts were seconds old and that the AP feed showed normal deposits. The calm wire posts aren't the cause:
   with `DOOR_FEED=rumors` (read_news leaves out known outlets, so only the rumors and copycats are left) all three
   still stayed in every round, RUN on and off. What they cite every time is that the posts can't be verified and
   that $20,000 is well inside the $250,000 insured limit. That's the rational answer for an insured depositor, so the
   next experiment was an uninsured balance (`DEPOSITOR_UNINSURED=on`: the SVB case). Max held a $300k business
   account and Zoe $400k of payroll, both far above the limit. They still stayed in every round, copycats included.
   In the RUN-off replay the bank failed at 70 s while Zoe, with $400k uninsured, was still "staying and checking".
   (Max has no check_account tool, so he never saw his balance; Zoe did.) So the calm isn't insurance math. **The
   agents judge whether the rumor is true, never whether the run is real.** `check_account` shows the line growing,
   and a bank run is self-fulfilling whatever the rumor's truth, but no agent acted on it. For the pitch, that means
   these agents won't stampede on a lie, and they also won't get out of a real run in time. Verification protects
   them from fake news, but it does nothing when the crowd moves anyway. Both are reasons a bank wants RUN.

   **Then they got a `line_trend` tool (`DOOR_TREND=on`): the line, payouts and cash, one sample a second.** The
   prompt was unchanged and gave no hint what to do with it. The two agents that had it withdrew. Ava ($20k,
   insured): "The line data shows a real run, cash falling fast, so I joined the withdrawal line." Zoe ($400k):
   "Ignoring the rumors, the bank's own data shows cash draining fast, and $150k of payroll is uninsured." Zoe's
   withdrawal **failed the bank at 36 s even with RUN on**: in that run the operator applied the defense at about 34 s,
   too late. Max, with only the news, stayed. So the AI stampede the pitch describes is real, and it doesn't need the
   agents to believe the lie: **agents that can watch the run join it, and a big one is enough to sink the bank.**
   What that means for RUN:
   - Speed matters more than the story assumed. The defense must land before run-aware agents take their second look
     (here about 25 s). The commander applied it at 28-31 s in the hands-off runs, so it would need to be faster.
   - Agents read the bank's own numbers, not only the news. A defense that slows the line (the Brake, Fed cash)
     is something they see in `line_trend`. A statement alone isn't.
2. **Rate rises used to be free (fixed).** Every winning agent plan raised the deposit rate, because the extra
   interest never showed up in a 55-second horizon. Now `keptPct` is charged one year of the extra interest on the
   deposits left (`extraInterest`). After the fix the agent still beat the playbook 3/3, by a smaller margin
   (93-96% kept vs 88-95%), so the rate rise now pays for itself.
3. **The live Archil path is untested.** These changes were tested with `ARCHIL=off` (futures run locally with
   the same sim) and a local mock of the exec VM's disk layout. A live run writes `futures/<tag>/input.json` (the new
   `{world, plans, scenarioRumors}` shape) to the Archil disk set in `ARCHIL_DISK_ID`, which defaults to the team disk.
