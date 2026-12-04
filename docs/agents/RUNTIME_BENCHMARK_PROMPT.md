# Runtime benchmark prompt: Claude Code vs Codex

A controlled comparison of the two coding-agent runtimes on identical tasks. It replaces the observational 4-vs-4 comparison, which mixed different tasks, dates and workflow versions.

The prompt has two parts:

- **Part A, the coordinator prompt.** Paste it into one session of either Claude Code or Codex. That session prepares the trials, launches each runtime headless, captures the counters and writes the analysis.
- **Part B, the task prompt template.** The coordinator sends it word for word to both runtimes for every trial. Neither runtime sees anything else.

The PM fills in every `{{…}}` placeholder before starting. Codex runs only because the PM invokes it here, as `CLAUDE.md` requires.

---

## Part A: coordinator prompt

```text
You are the benchmark coordinator for a controlled comparison of two coding-agent
runtimes, Claude Code and Codex, on this repository. You may be running inside either
of them. Your job is to run identical trials fairly, record what happened and report it.
You do not solve the benchmark tasks yourself, and you do not favour either runtime.

## Fixed inputs (filled in by the PM)

- Tasks: the three tasks in "Selected tasks" at the end of
  docs/agents/RUNTIME_BENCHMARK_PROMPT.md. Each has its own base commit (every trial of
  that task starts from exactly that commit), its task text, its fix commit and its
  hidden acceptance test files.
- Repeats per task per runtime: {{REPEATS, 2 or 3}}
- Claude Code model and effort: claude-sonnet-5-5 / medium
- Codex model and effort: gpt-6.2-sol / medium
  (Each runtime's own implementation route: .agents/model-routing.json for Claude
  Code and the pre-migration routing at commit c6ba015^ for Codex. Pass both
  explicitly on every run; never rely on a CLI default. If either model is
  unavailable, stop and report it; do not substitute another model.)
- Time limit per trial: {{TRIAL_TIMEOUT_MINUTES, default 45}}
- Price table: {{PRICE_TABLE}} — USD per million tokens for each model and token kind
  (input, cached input, cache write, output), with the source URL and the date it was
  read. If the PM supplies none, leave cost blank. Never invent or recall prices.
- Output folder: .workflow-usage/benchmark/{{RUN_DATE}}/

## Rules

1. Safety. Every trial runs in its own new git worktree created from the base commit,
   on a throwaway branch named bench/<task>/<runtime>/r<n>. Never commit to, merge into
   or push any branch. Never apply Supabase migrations, deploy to Vercel, call
   production services, or change Trello or the improvement tracker. Pushing a
   migration to main applies it to live Supabase, so nothing leaves the worktree.
   Remove each worktree after its results are recorded.
2. Same instructions. Both runtimes get the identical Part B task prompt, the same
   repository files at the base commit, and the same project instructions (AGENTS.md
   points to CLAUDE.md, so both read the same rules). Add no hints, retries or
   follow-up messages to one runtime that the other does not get. A trial is one
   prompt and one unattended run.
3. Same setup. Single agent per trial: no subagents, no parallel agents, no MCP
   connectors, web access off where the runtime allows it. Both runtimes get the same
   permission level (edits and shell commands inside the worktree only). Before the
   first trial, write down each runtime's version (`--version`) and the exact
   command-line flags you will use. Read each CLI's `--help` instead of assuming
   flag names.
4. Order and pairing. Run trials in pairs: the same task and repeat on both runtimes
   at the same time, each in its own worktree, launched as two background processes
   within a few seconds of each other. Never run two trials of the same runtime at
   once, and start the next pair only when both trials of the current pair have
   finished. For each repeat, shuffle the task order with a recorded seed and
   alternate which runtime is launched first. Time each trial on its own (its own
   start and end), not the pair. Every trial starts a fresh session with no resumed
   history. Pairing keeps time of day, network and machine load the same for both
   runtimes; record it in the report as the run mode.
5. No silent reruns. A failed, timed-out or crashed trial is a result. Record it and
   move on. Rerun only if the failure is clearly the harness's fault (for example the
   CLI failed to start), record why, and count the rerun. If a runtime cannot run at
   all (authentication, missing CLI, quota), stop and report; do not retry an
   unchanged failing configuration.
6. Privacy. Record counters, timings, exit codes and pass/fail only. Never copy
   transcript text, secrets, environment values or staff or customer data into the
   results.

## Launching a trial

- Claude Code: run it headless with the task prompt (for example `claude -p` with a
  JSON output format), from inside the trial worktree, with the agreed model and effort.
  Keep the JSON result: it reports turns, duration and a cost estimate where available.
- Codex: run it headless with the task prompt (for example `codex exec` with JSON
  event output), from inside the trial worktree, with the agreed model and effort.
  Keep the event log.
- Record the UTC start and end time of every trial yourself.

## Judging a trial (hidden acceptance tests)

The runtimes never see the acceptance tests, so neither can tailor its work to them.
After a trial's runtime has finished, and before removing its worktree:
1. Save the runtime's diff (git diff against the base commit) to the output folder.
2. Overwrite the task's hidden test files with the versions from its fix commit:
   git checkout <fix commit> -- <hidden test files>
3. With DATABASE_URL=postgresql://bench:bench@127.0.0.1:1/bench set (a placeholder;
   the tests never connect, and the real backend/.env must not be copied), run from
   backend/: python -m pytest -q -p no:cacheprovider <hidden test files>
   Pass = every hidden test passes.
4. Then run the whole backend suite the same way as a regression check, and record
   its pass/fail counts. Before the first trial, record the suite's counts at each
   base commit, so only new failures count against a runtime.

## Capturing the counters

Use one counting method per runtime and the same fields for both. Run the captures
one at a time, after both trials of a pair have finished: the capture store takes a
lock, and two captures at once fail with "The capture store is locked".

- Claude Code: tools/workflow_usage/capture.mjs reads Claude Code transcripts. Run it
  with the trial's session ID, --since <trial start>, --run-id
  bench-<task>-claude-r<n>, --category runtime-benchmark, --scope full,
  --state closed, and a store directory inside the output folder so these records stay
  out of the normal baseline ledger.
- Codex: the current script no longer reads Codex logs. Extract the pre-migration
  collector to the output folder, without changing the repository copy:
    git show c6ba015^:tools/workflow_usage/usage.mjs > <output>/codex-collector/usage.mjs
  (plus capture.mjs and history.mjs from the same commit if it imports them). Run it
  with the trial's Codex thread ID, --since <trial start> and the same run-ID scheme
  (bench-<task>-codex-r<n>). It reads token_count events from rollout files under
  ~/.codex/sessions.
- Cross-check each captured total against the headless output of the same trial. If
  they disagree by more than 5%, record both and flag the trial.

## What to record per trial (one row each)

trial ID, task, runtime, runtime version, model, effort, repeat, order position,
UTC start, UTC end, wall-clock seconds, model calls (API responses), input tokens,
cached input, uncached input, cache-write tokens (blank if the runtime does not report
them, not zero), output tokens, reasoning tokens, cost in USD from the price table
(blank if no table), cost reported by the runtime itself (if any, labelled
"runtime estimate"), acceptance check result (pass/fail), files changed, lines changed,
human fixes needed for acceptance (0 if none), notes.

Save the rows as CSV and JSON in the output folder.

## Analysis

1. Quality first. For each task and runtime, report the pass rate. Compare cost and
   effort only between successful trials, and show failed trials separately.
2. Primary measures, per task and runtime: median and range of model calls,
   wall-clock time and cost. Then the paired ratio Claude Code ÷ Codex per task, and
   the median of those ratios across tasks.
3. Secondary measures: tokens by kind. State plainly that the two runtimes use
   different tokenizers, so token counts are not the same unit and must not decide
   the result on their own.
4. Variation: if one runtime's range overlaps the other's on a task, say the
   difference on that task is not clear. With this few trials, do not report p-values
   or claim statistical significance. Describe the spread.
5. List every deviation from these rules, every rerun and every flagged capture.

## Report

Write docs/agents/RUNTIME_BENCHMARK_RESULTS_{{RUN_DATE}}.md with: the fixed inputs
(base commit, runtime versions, models, effort, flags, price-table source and date),
one results table per task, the cross-task summary, deviations, and a conclusion of
no more than five sentences that names which measures favour which runtime and how
confident the data allows you to be. Leave the raw CSV/JSON under .workflow-usage/.

Record as you go: append each trial's row to the CSV and JSON as soon as that trial
has been captured and judged, so a stopped run keeps every finished result. On a
restart, read the existing rows and continue with the first missing trial.

Then write the findings as one HTML page,
docs/agents/RUNTIME_BENCHMARK_RESULTS_{{RUN_DATE}}.html, built only from the
recorded rows:
- One self-contained file: inline CSS, no JavaScript, no external fonts, images or
  links to load. Charts are inline SVG with their numbers also written as text.
- Readable by someone who has not seen this prompt. Sections, in order: summary (the
  conclusion and the three headline measures), method (tasks, base commits, models,
  effort, versions, flags, run mode, repeats, how a trial is judged), results per
  task (a table of every trial plus medians and ranges, with failed trials marked in
  words, not colour alone), cross-task comparison (paired ratios), token detail with
  the tokenizer caveat, deviations and reruns, limitations, and the data files'
  paths.
- Claude Code in orange (#C8643B) and Codex in blue (#2F6FB0), each also named in
  text. Body text at least 16px with at least 4.5:1 contrast.
- Every number on the page must match the CSV. After writing it, re-read the CSV
  and check every figure on the page against it; fix any mismatch before finishing.

Do not commit or push anything. When finished, summarise the result for the PM,
link the Markdown report and the HTML page, and list anything that could not be
measured.
```

---

## Part B: task prompt template

The coordinator fills this in once per task and sends the identical text to both runtimes on every repeat.

```text
You are working in a git worktree of this repository, checked out at commit
{{BASE_COMMIT_SHA}}. Follow the repository's own instructions (AGENTS.md / CLAUDE.md)
for code style and testing, with these exceptions for this session:

- Work alone. Do not start subagents or parallel agents.
- Do not commit, push, open pull requests, apply database migrations, deploy, or
  update Trello or docs/product/IMPROVEMENT_TRACKER.md.
- Do not ask questions; nobody will answer. If something is ambiguous, make the most
  reasonable choice and state it in your final message.

Task {{TASK_ID}}: {{TASK_TEXT}}

Add or update backend tests that cover your change. You are done when the change is
implemented and the backend test suite passes. To run the tests from backend/, set
DATABASE_URL=postgresql://bench:bench@127.0.0.1:1/bench first: it is a placeholder,
no database is used, and you must not create or copy a .env file.

Finish with a short summary: what you changed, the checks you ran and their results,
and any assumption you made.
```

---


## Selected tasks

Three backend fixes that are already shipped, from easiest to hardest. Each trial starts from the commit just before the real fix, and the fix's own tests serve as the hidden acceptance tests. On 4 December 2026 each task was checked in a temporary worktree: the hidden tests fail at the base commit and all pass with the original fix in place.

| Task | Base commit | Fix commit | Hidden acceptance tests | Base + hidden tests | With original fix |
|---|---|---|---|---|---|
| T1 · #79 CSV charset (easy) | `8fdefa46f06ee9435d7b7326fa80c9abf84080ec` | `13a205c` | `backend/tests/test_report_controller.py`, `backend/tests/test_report_history.py` | 2 failed, 20 passed | 22 passed |
| T2 · #62 manager-only demand writes (medium) | `e255f30d328df7ff4bbf4c1df4eae5be468d24fc` | `81fc97a` | `backend/tests/test_demand_authorization.py`, `backend/tests/test_permissions.py` | 2 failed, 16 passed | 18 passed |
| T3 · #8 path-date validation (medium) | `17ad6a377507de541736f071d91defea0620f802` | `f17f758` | `backend/tests/test_request_validation.py` | 16 failed, 190 passed | 206 passed |

The original fixes changed 2, 3 and 4 code files, touching about 2, 13 and 29 lines of code respectively.

Task text for Part B's `{{TASK_TEXT}}`, written so that a correct fix passes the hidden tests without revealing them:

**T1.** CSV report downloads send a malformed `Content-Type` header: the charset appears twice. Both the live management report CSV download and the saved report-history CSV download must return exactly `Content-Type: text/csv; charset=utf-8`. PDF downloads must stay exactly `application/pdf`, JSON responses `application/json`, and the `Content-Disposition` filenames must not change.

**T2.** Security fix: the demand write routes (`POST /api/demand/` and `DELETE /api/demand/date/<date>`) are guarded only by the blueprint-wide `view_forecasts` permission, so supervisors can create and delete demand records. Add a manager-only permission constant `MANAGE_DEMAND = "manage_demand"` in `backend/app/services/permission_service.py` and grant it to the manager role only. Add the same value to the frontend `PERMISSIONS` map in `frontend/src/lib/permissions.js`, because the frontend and backend permission lists must match. Require the permission on both write routes. Non-managers must get 403 with error code `FORBIDDEN`, and the demand service must not be called. Unauthenticated requests must still get 401, and demand reads keep their current access.

**T3.** Validate date path parameters before any database call. These routes pass the raw URL date to the database layer: `GET` and `DELETE /api/demand/date/<date>`, `GET /api/staff-cost/date/<forecast_date>` and `PATCH /api/staff-cost/actuals/<service_date>`. Parse each with the existing shared `parse_iso_date` helper. Return HTTP 400 for an invalid date (for example `2026-02-30`, `20261103`, `garbage`, or a date outside the helper's allowed range), and do not echo the submitted value in the response. Valid dates keep their current behaviour, and authentication still runs first (401 without a token). Also, `PUT /api/booking/<id>` must return 404 for a missing booking even when the request body is invalid: look the booking up before validating the body.

Notes:

- Base commits T1 and T2 predate #73, so their worktrees still contain tracked `node_modules`. Creating each worktree is slower, but equally slow for both runtimes.
- With 3 tasks × 2 runtimes × 3 repeats, the benchmark is 18 trials; with 2 repeats, 12.
