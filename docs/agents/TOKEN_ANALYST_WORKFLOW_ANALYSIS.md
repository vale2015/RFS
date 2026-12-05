# Token analyst: functional analysis and workflow

5 December 2026 · #68 (Partial) · Read-only analysis; no code changed

Sources: [analyst runbook](TOKEN_USAGE_ANALYST.md), [optimisation actions](TOKEN_USAGE_OPTIMISATION_ACTIONS.md), `.claude/agents/rfs-token-analyst.md`, `.claude/skills/token-usage-analyst/SKILL.md`, `tools/workflow_usage/{usage,history,capture}.mjs`, `.agents/model-routing.json`.

## What it is

The "token reviewer" has two parts:

1. **Deterministic counters (Node scripts).** They do all the arithmetic. No model is involved.
2. **`rfs-token-analyst` subagent.** It runs on claude-haiku-5-5 at low effort with only the `Read` tool. It interprets a sanitized brief and returns at most three ranked recommendations in 180 words or fewer.

It runs only when the coordinator invokes it. No hook, schedule or background service is installed.

## Workflow

```mermaid
flowchart TD
  A[Delivery workflow ends<br/>triage → engineer → reviewer → backlog handoff] --> B[Coordinator runs capture.mjs<br/>--session --since --run-id --category --scope --state]
  B --> C[usage.mjs collectUsage<br/>reads ~/.claude/projects/&lt;project&gt;/&lt;session&gt;.jsonl<br/>+ &lt;session&gt;/subagents/*.jsonl]
  C --> D[Normalise and deduplicate<br/>one count per requestId · skip &lt;synthetic&gt;<br/>input = uncached + cache write + cache read]
  D --> E[history.mjs recordUsage<br/>locked upsert by stable run ID · overlap check<br/>never reopens a closed run]
  E --> F[evaluate flags<br/>F1 avg input ≥50k over ≥10 responses<br/>F2 root input ≥250k and ≥60% share<br/>F3 total &gt;1.5× median of ≥3 comparable runs]
  F --> G[Write .workflow-usage/<br/>usage-history.json · USAGE_HISTORY.md · OPTIMIZATION_FLAGS.md<br/>reports/&lt;run&gt;.json/.md · briefs/&lt;run&gt;.json]
  G --> H[4-line console summary]
  H --> I[Agent: subagent_type rfs-token-analyst<br/>fresh context · brief only]
  I --> J[≤3 ranked items: priority · evidence · action · success check]
  J --> K[Coordinator saves review to .workflow-usage/reviews/<br/>and reports important flags in the PM handoff]
  K --> L[Re-run capture.mjs with the SAME run ID<br/>to add the analyst's own overhead · no second analysis]
```

### Step detail

| Step | Component | What it does | Guarantees |
| --- | --- | --- | --- |
| 1. Collect | `usage.mjs` | Finds the root session transcript and its subagent transcripts. Reads only assistant `usage` records inside `--since`/`--until` and optionally one `--prompt`. | Dedupes by `requestId` (Claude Code writes one line per content block) and skips `<synthetic>` records. Derives a stable UUID for each subagent, so raw agent IDs are never stored. Missing fields stay `unavailable`, not 0. Rejects linked paths that escape the transcript root. |
| 2. Normalise | `normalizeUsage` | Input = uncached + cache write + cache read. Reasoning = thinking subset of output. | Cached input and reasoning are subsets, never added twice. Total = input + output. |
| 3. Record | `history.mjs` | Inserts or refreshes one ledger entry per run ID. Stores window, category, scope (`full`/`partial`), state (`snapshot`/`closed`), models and coverage. | A file lock blocks concurrent writers. Rejects overlapping windows. A closed run is never reopened. An invalid ledger is never auto-reset. |
| 4. Flag | `evaluate` | Applies the three thresholds above. | The baseline flag (F3) counts only earlier full, closed, observed runs in the same category and selection type. Flags are candidates, not proof of waste. |
| 5. Brief | `capture.mjs analystBrief` | Builds a compact JSON brief: totals, `by_model`, `root_input_tokens`, coverage, flags and the number of comparable prior runs. | No prompts, tool arguments or paths. If writing the derived files fails, the ledger stays saved and the message tells you how to regenerate them. |
| 6. Analyse | `rfs-token-analyst` | Checks coverage and sample size, then ranks opportunities by uncached input and output, not only cached volume. | Read-only. Cannot implement, approve or invoke another analyst. Never infers money, retries or repeated tool calls from counters. |
| 7. Close out | Coordinator | Saves the review, reports flags, and refreshes the same run ID to count the analyst's overhead. | A pre-reply capture is labelled a snapshot. |

## Current state (checked in this session)

- `node --test tools/workflow_usage/*.test.mjs` passes 24 of 24 tests with 0 skipped.
- Model routing and the profile frontmatter agree: `token_analysis` uses `rfs-token-analyst`, claude-haiku-5-5, low effort.
- The runbook's #72 checkpoint still says the Claude Code migration's "independent review is pending".
- Recorded measurement outcomes so far (actions 9–13) come from analyst findings, which shows the loop produces actionable results.

## Gaps and suggested improvements

These are proposed follow-ups under #68. None is implemented yet, and none has its own tracker number until the PM accepts it.

| # | Finding | Evidence | Suggested action | Success check |
| --- | --- | --- | --- | --- |
| A | **History is lost in cloud sessions.** `.workflow-usage/` is git-ignored and local. A cloud container starts empty, so the ledger and baselines do not carry over between sessions. | `.workflow-usage` is absent in this container. Action 6 still has fewer than 3 comparable runs per category. | Decide where cloud-session history persists. One option is to commit sanitized ledger rows (counters only) to a private branch or file. | The baseline flag can evaluate after 3 comparable runs, whatever host they ran on. |
| B | **The analyst cannot see per-role costs.** The report has `by_thread`, but the brief keeps only `by_model` and the root's input. Recent findings (actions 10 and 13) depend on per-role first-response input, which the coordinator computed by hand. | `capture.mjs` `analystBrief` omits `by_thread`. | Add per-thread role label, response count, first-response input and average input to the brief, still sanitized. | The analyst can reproduce the action 10 and 13 measurements from the brief alone. |
| C | **Activation is manual.** The step depends on coordinator discipline, and #68 notes it is sometimes done ad hoc. | The runbook's Activation section; no hook is installed. | Keep it manual, but add a checklist line to the `backlog-handoff` skill: "capture → analyst → refresh". Consider a reviewed hook later. | Every delivery workflow has a ledger entry and a saved review. |
| D | **The runbook has stale Windows/VS Code wording.** It says "Work only in the VS Code project folder" and its examples are PowerShell, which conflicts with cloud/Claude Code use. | `TOKEN_USAGE_ANALYST.md`, "Collect and review" section. | Make the commands shell-neutral and refer to the session checkout. | The commands run unchanged in a cloud session. |
| E | **Independent review of the #72 migration is still open.** | Runbook checkpoint. | Run an `rfs-automation-reviewer` pass on `tools/workflow_usage/`. | A review is recorded and the tracker evidence is updated. |
| F | **Only three heuristic flags exist, and none covers per-role start-up cost.** | `history.mjs` thresholds. | After B, add a candidate flag for subagent first-response input of 40k or more. | The flag fires on unrestricted-engineer runs and stays quiet on restricted reviewers. |
