# Always-on token cost gates with self-fix (#96)

5 December 2026 · Tracker [#96](../product/IMPROVEMENT_TRACKER.md) (Partial) · Follow-up to #68

**Status:** step 1 (per-run capture, cost estimate, gates and rule-based fixes) is built and independently reviewed: 41/41 tests, on the session branch, not yet on `main`. Steps 2–5 are planned. Nothing runs automatically yet.

![#96 workflow: measure every engineer and reviewer run, then trial, keep or roll back fixes](../diagrams/agentic/token-self-fix-96.png)

## A · Every engineer or reviewer run

```mermaid
flowchart TD
  A1[Coordinator invokes engineer or reviewer] --> A2[Specialist finishes]
  A2 -->|fires automatically| A3["SubagentStop hook (planned, step 2)<br/>engineer/reviewer only · recursion guard · never blocks"]
  A3 --> A4["Measure the run: run.mjs (built)<br/>first-response input, average input, uncached, output, share"]
  A4 --> A5["API-price estimate (built)<br/>not a subscription charge"]
  A4 --> A6["Gates: gates.json (built)<br/>pass / fail / unknown"]
  A6 --> A7["Rule-based fix per failed gate (built)"]
  A7 --> A8["Haiku analyst after every run (planned, step 2)<br/>≤3 ranked fixes"]
  A8 --> A9["Counters-only record committed to docs/agents/usage/ (planned, step 4)"]
  A9 --> B1
```

## B · Self-fix loop

```mermaid
flowchart TD
  B1{"Same gate failed on ≥2 comparable runs? (planned, step 3)"} -->|no| B0[No change]
  B1 -->|yes| B2[Analyst picks a fix from the allowlist]
  B2 -->|outside allowlist| PM1[Proposal waits for PM approval]
  B2 --> B3["Apply as a logged trial<br/>tuning.json or profile tools: line"]
  B3 --> B4[Re-measure the next 3 comparable runs]
  B4 -->|success check met| B5[Keep: new default]
  B4 -->|not met| B6["Roll back: logged as didn't help, never retried automatically"]
  B5 --> PM2[Report to PM: usage log and #96 card]
  B6 --> PM2
```

## Limits (PM decision, 5 December 2026)

| May change automatically (allowlist) | Never automatic (always the PM) |
| --- | --- |
| Packet and handoff word limits | Removing or skipping independent review, tests or security checks |
| Engineer and reviewer tool allowlists (`tools:` line) | Changing engineer or reviewer models |
| Backlog and analyst effort level | Pushing to `main` |
| Backlog packet carries the exact tracker row text | Production data or deployments |
| Coordinator publication checks batched into one command | |

## Gates (step 1, `tools/workflow_usage/gates.json`)

Each gate reads **pass**, **fail** or **unknown**. If coverage isn't fully observed, every gate reads unknown.

- **Engineer and reviewer:** a first-response input limit, and average input under 200k.
- **Backlog:** at most 8 responses, and under 10% of the workflow's input.
- **Coordinator:** under 50% root share. Root tool calls under 12 always read unknown, because token counters can't measure tool calls.

Prices (USD per million tokens) come from the Claude API model table of 3 November 2026:

- Opus 5.5: $4 input, $20 output
- Sonnet 5.5: $2 input, $10 output
- Haiku 5.5: $0.10 input, $0.50 output

## Open points for the PM

1. **Backlog and coordinator runs aren't measured automatically.** The hook covers only engineer and reviewer runs. Should it also cover the backlog handoff, and the coordinator at the end of a workflow?
2. **The analyst runs after every run, even when all gates pass.** Keep this, or run it only when a gate fails?
3. **Each fix needs at least 5 comparable runs:** 2 failing runs to start a trial and 3 to judge it.
4. **A change to an agent's tool list takes effect only in a new session,** so some trials span sessions.
5. **Coordinator tool calls (action 12) stay unknown** unless separate tool-call tracking is added.

Related: [token analyst analysis](TOKEN_ANALYST_WORKFLOW_ANALYSIS.md) · [optimisation actions](TOKEN_USAGE_OPTIMISATION_ACTIONS.md) · [analyst runbook](TOKEN_USAGE_ANALYST.md)
