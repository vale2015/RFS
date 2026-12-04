# Runtime benchmark results: Claude Code vs Codex (2026-12-04)

Controlled comparison run with [the benchmark prompt](RUNTIME_BENCHMARK_PROMPT.md). Findings page: [RUNTIME_BENCHMARK_RESULTS_2026-12-04.html](RUNTIME_BENCHMARK_RESULTS_2026-12-04.html). Raw data: `.workflow-usage/benchmark/2026-12-04/` (local, git-ignored).

## Conclusion

Both runtimes passed every hidden acceptance test (Claude Code 9/9, Codex 9/9) with no new regression-suite failures, so quality does not separate them on these three tasks. Claude Code finished faster on every task: the median of its per-task wall-clock ratios to Codex is 0.35, and the two runtimes' ranges do not overlap on any task. Claude Code also made fewer model calls (median ratio 0.60); the ranges are clearly separate on T2 and T3 but overlap on T1. Cost could not be compared, because no price table was supplied and Codex reports no cost; token totals favour Claude Code (median ratio 0.71) but use different tokenizers and must not decide the result. With three trials per task on one machine and one day, and with Codex's shell running inside a Windows sandbox that Claude Code's did not use, treat the speed and call-count differences as consistent but not as precise effect sizes.

## Fixed inputs

| Input | Value |
|---|---|
| Run date (UTC) | 2026-12-04 |
| Claude Code | `claude.exe` 2.1.336 (VS Code extension bundled copy, run by full path) |
| Codex | `codex.exe` codex-cli 0.166.0-alpha.5.1 (Codex app bundled copy, run by full path) |
| Models / effort | Claude Code: `claude-sonnet-5-5` / medium. Codex: `gpt-6.2-sol` / medium |
| Claude Code flags | `claude.exe -p --model claude-sonnet-5-5 --effort medium --output-format json --strict-mcp-config --disallowedTools Agent,WebFetch,WebSearch --permission-mode acceptEdits --allowedTools Bash,PowerShell --permission-prompts none --session-id <uuid>   (prompt on stdin)` |
| Codex flags | `codex.exe exec -m gpt-6.2-sol -c model_reasoning_effort=medium -c web_search="disabled" -c windows.sandbox="elevated" --ignore-user-config -s workspace-write --json -o <last-message file> -   (prompt on stdin)` |
| Repeats | 3 per task per runtime (18 trials, 9 pairs) |
| Time limit | 45 minutes per trial |
| Run mode | Paired: both runtimes on the same task and repeat at once, separate worktrees, launched 2 s apart; next pair only after both finished. Task order shuffled per repeat with seeds 2026120401–2026120403; first-launched runtime alternated by pair. |
| Price table | None supplied. Every price-table cost is blank. Claude Code's own cost figure is shown as "runtime estimate". |
| Judging | Hidden acceptance tests from each fix commit, run after the trial with a placeholder `DATABASE_URL`; then the whole backend suite as a regression check against the base-commit baseline. |

| Task | Base commit | Fix commit | Hidden tests | Baseline suite (base + hidden tests) |
|---|---|---|---|---|
| T1 · #79 CSV charset (easy) | `8fdefa46f06ee9435d7b7326fa80c9abf84080ec` | `13a205c` | backend/tests/test_report_controller.py, backend/tests/test_report_history.py | 284 passed, 2 failed (only the hidden tests) |
| T2 · #62 manager-only demand writes (medium) | `e255f30d328df7ff4bbf4c1df4eae5be468d24fc` | `81fc97a` | backend/tests/test_demand_authorization.py, backend/tests/test_permissions.py | 273 passed, 2 failed (only the hidden tests) |
| T3 · #8 path-date validation (medium) | `17ad6a377507de541736f071d91defea0620f802` | `f17f758` | backend/tests/test_request_validation.py | 488 passed, 16 failed (only the hidden tests) |

## T1 · #79 CSV charset (easy)

| Trial | Pair · order | Result | Seconds | Model calls | Total tokens | Output tokens | Files / lines changed | Runtime estimate (USD) |
|---|---|---|---|---|---|---|---|---|
| T1-codex-r1 | 2 · 1 | pass (22/22 hidden) | 89 | 11 | 409,168 | 2,365 | 4 / 40 | — |
| T1-claude-r1 | 2 · 2 | pass (22/22 hidden) | 31 | 6 | 260,725 | 2,039 | 4 / 30 | 0.1275 |
| T1-claude-r2 | 5 · 1 | pass (22/22 hidden) | 25 | 6 | 260,047 | 2,046 | 4 / 32 | 0.1258 |
| T1-codex-r2 | 5 · 2 | pass (22/22 hidden) | 95 | 10 | 365,562 | 2,862 | 4 / 44 | — |
| T1-claude-r3 | 7 · 1 | pass (22/22 hidden) | 48 | 10 | 450,035 | 3,509 | 4 / 33 | 0.1682 |
| T1-codex-r3 | 7 · 2 | pass (22/22 hidden) | 79 | 9 | 327,520 | 2,248 | 4 / 47 | — |

| Measure (passing trials) | Claude Code median (range) | Codex median (range) | Ratio Claude ÷ Codex | Ranges overlap? |
|---|---|---|---|---|
| Pass rate | 3/3 | 3/3 | — | — |
| Model calls (API responses) | 6 (6–10) | 10 (9–11) | 0.60 | yes: difference not clear |
| Wall-clock seconds | 31 (25–48) | 89 (79–95) | 0.35 | no |
| Total tokens | 260,725 (260,047–450,035) | 365,562 (327,520–409,168) | 0.71 | yes: difference not clear |
| Cost (price table) | — | — | — | not measurable |

## T2 · #62 manager-only demand writes (medium)

| Trial | Pair · order | Result | Seconds | Model calls | Total tokens | Output tokens | Files / lines changed | Runtime estimate (USD) |
|---|---|---|---|---|---|---|---|---|
| T2-claude-r1 | 1 · 1 | pass (18/18 hidden) | 51 | 8 | 375,708 | 4,076 | 4 / 74 | 0.1826 |
| T2-codex-r1 | 1 · 2 | pass (18/18 hidden) | 125 | 12 | 458,149 | 3,719 | 5 / 91 | — |
| T2-codex-r2 | 6 · 1 | pass (18/18 hidden) | 123 | 12 | 456,171 | 3,878 | 5 / 93 | — |
| T2-claude-r2 | 6 · 2 | pass (18/18 hidden) | 29 | 5 | 237,601 | 3,086 | 4 / 68 | 0.1413 |
| T2-claude-r3 | 9 · 1 | pass (18/18 hidden) | 31 | 7 | 323,438 | 3,204 | 5 / 71 | 0.1636 |
| T2-codex-r3 | 9 · 2 | pass (18/18 hidden) | 100 | 10 | 353,235 | 3,134 | 4 / 88 | — |

| Measure (passing trials) | Claude Code median (range) | Codex median (range) | Ratio Claude ÷ Codex | Ranges overlap? |
|---|---|---|---|---|
| Pass rate | 3/3 | 3/3 | — | — |
| Model calls (API responses) | 7 (5–8) | 12 (10–12) | 0.58 | no |
| Wall-clock seconds | 31 (29–51) | 123 (100–125) | 0.25 | no |
| Total tokens | 323,438 (237,601–375,708) | 456,171 (353,235–458,149) | 0.71 | yes: difference not clear |
| Cost (price table) | — | — | — | not measurable |

## T3 · #8 path-date validation (medium)

| Trial | Pair · order | Result | Seconds | Model calls | Total tokens | Output tokens | Files / lines changed | Runtime estimate (USD) |
|---|---|---|---|---|---|---|---|---|
| T3-claude-r1 | 3 · 1 | pass (206/206 hidden) | 54 | 8 | 434,593 | 5,587 | 5 / 89 | 0.2509 |
| T3-codex-r1 | 3 · 2 | pass (206/206 hidden) | 137 | 14 | 594,326 | 3,677 | 6 / 109 | — |
| T3-codex-r2 | 4 · 1 | pass (206/206 hidden) | 123 | 12 | 529,223 | 3,528 | 6 / 91 | — |
| T3-claude-r2 | 4 · 2 | pass (206/206 hidden) | 45 | 6 | 326,527 | 4,571 | 5 / 85 | 0.3179 |
| T3-codex-r3 | 8 · 1 | pass (206/206 hidden) | 124 | 12 | 553,210 | 3,872 | 6 / 110 | — |
| T3-claude-r3 | 8 · 2 | pass (206/206 hidden) | 45 | 9 | 483,623 | 5,160 | 5 / 83 | 0.2315 |

| Measure (passing trials) | Claude Code median (range) | Codex median (range) | Ratio Claude ÷ Codex | Ranges overlap? |
|---|---|---|---|---|
| Pass rate | 3/3 | 3/3 | — | — |
| Model calls (API responses) | 8 (6–9) | 12 (12–14) | 0.67 | no |
| Wall-clock seconds | 45 (45–54) | 124 (123–137) | 0.36 | no |
| Total tokens | 434,593 (326,527–483,623) | 553,210 (529,223–594,326) | 0.79 | no |
| Cost (price table) | — | — | — | not measurable |

## Cross-task summary

| Measure | T1 ratio | T2 ratio | T3 ratio | Median ratio |
|---|---|---|---|---|
| Model calls (API responses) | 0.60 | 0.58 | 0.67 | 0.60 |
| Wall-clock seconds | 0.35 | 0.25 | 0.36 | 0.35 |
| Total tokens | 0.71 | 0.71 | 0.79 | 0.71 |
| Cost | — | — | — | not measurable |

Ratios below 1 mean Claude Code used less. Each ratio is the Claude Code median divided by the Codex median for that task.

## Token detail (secondary)

The runtimes use different tokenizers, so a token from one is not the same unit as a token from the other. Token counts must not decide the result on their own.

| Task | Runtime | Input (median) | Cached input (median) | Uncached input (median) | Cache write (median) | Output (median) | Reasoning (median) | Total (median) |
|---|---|---|---|---|---|---|---|---|
| T1 | Claude Code | 258,686 | 237,901 | 20,785 | 20,773 | 2,046 | 38 | 260,725 |
| T1 | Codex | 362,700 | 320,640 | 43,027 | not reported | 2,365 | 242 | 365,562 |
| T2 | Claude Code | 320,234 | 294,748 | 25,486 | 25,472 | 3,204 | 70 | 323,438 |
| T2 | Codex | 452,293 | 360,704 | 47,006 | not reported | 3,719 | 360 | 456,171 |
| T3 | Claude Code | 429,006 | 390,038 | 38,968 | 38,952 | 5,160 | 158 | 434,593 |
| T3 | Codex | 549,338 | 504,576 | 50,105 | not reported | 3,677 | 476 | 553,210 |

Claude Code helper model (`claude-haiku-5-5`, separate line, not in the Sonnet totals): median total 1,811 tokens per trial, from Claude Code's own headless output; its call count is not available. Claude Code's own cost estimate across all nine trials: 1.7093 USD (runtime estimate, includes the helper model). Codex reports no cost.

## Deviations, reruns and flagged captures

- Neither CLI was installed on PATH. With PM approval, both runtimes ran from bundled executables by full path: Claude Code 2.1.336 from the VS Code extension and Codex 0.166.0-alpha.5.1 from the Codex app.
- Permission level is not identical (PM-accepted). Codex ran with its workspace-write Windows sandbox, which confines shell writes to the worktree. Claude Code could auto-approve edits in its working folder and run Bash and PowerShell commands, but its shell commands were not confined by an OS sandbox.
- Claude Code's allowed tools were Bash and PowerShell rather than Bash alone, because PowerShell is Claude Code's second shell tool on Windows. Both prompts were passed on standard input, not as a command-line argument.
- Codex ran with --ignore-user-config, so the user's Codex plugins and its node_repl MCP server were not loaded; the Windows sandbox mode from that config was set explicitly instead. Codex has no flag that disables subagents; its event logs contain only agent messages, shell commands and file changes, so no subagent use was seen. Claude Code's Agent tool was disallowed.
- Claude Code made small helper calls to claude-haiku-5-5 that its transcript does not record. Per PM direction they are a separate line, taken from Claude Code's headless output; their call count is not available.
- Harness fault in pair 2: deleting the Codex worktree failed with a permission error (a .pytest_cache folder created by Codex's sandbox user), which stopped the harness before the Claude Code trial of that pair (T1-claude-r1) was judged. Its worktree was intact, so it was judged afterwards without a rerun. Its start time was reconstructed as the Codex launch time plus 2 s; the end time as start plus the measured 30.89 s.
- Reruns: none. Failed or timed-out trials: 0. Flagged captures: 0 (largest difference between the counter capture and the runtime's own total: 0%).
- Six Codex worktree folders could not be deleted without administrator rights (listed in leftovers.json). Their git worktree records and bench branches were removed; the folders sit outside the project and do not affect the results.
- In 4 of 9 trials Codex also edited docs/agents/CONTEXT_HANDOVER.md, following the repository's handover rule; Claude Code never did. These edits count in Codex's files and lines changed.
- Most runtimes also edited the hidden test files themselves. As the protocol requires, those files were overwritten with the fix commit's versions before judging, so each runtime's own test changes in those files were not judged.
- A short smoke test of both runtimes (a trivial prompt, not a benchmark task) ran before the first trial to check the harness. It is not counted.

## Limitations

- Three trials per task per runtime on one Windows machine, on one day, between 09:14 and 09:35 UTC. The spread is described, not tested statistically.
- Codex's shell commands ran inside a Windows sandbox and Claude Code's did not. Sandbox start-up per command may add to Codex's wall-clock time, so part of the speed difference may come from the setup rather than the runtime itself.
- Model calls are counted from each runtime's own records: deduplicated API responses in Claude Code transcripts, and token-count records in Codex rollout files. They are the closest available equivalents, not identical definitions.
- Cost could not be measured. No price table was supplied, and only Claude Code reports its own estimate.
- All three tasks are small backend fixes with existing tests. The results may not hold for larger or less-specified work.
- The coordinator (this benchmark harness's controller) was itself a Claude Code session on the same Claude account. It was mostly idle while the trials ran.

## Data files

- `.workflow-usage/benchmark/2026-12-04/results.csv`
- `.workflow-usage/benchmark/2026-12-04/results.json`
- `.workflow-usage/benchmark/2026-12-04/baseline.json`
- `.workflow-usage/benchmark/2026-12-04/schedule.json`
- `.workflow-usage/benchmark/2026-12-04/diffs/`
- `.workflow-usage/benchmark/2026-12-04/junit/`
- `.workflow-usage/benchmark/2026-12-04/logs/`
- `.workflow-usage/benchmark/2026-12-04/capture-store/`
- `.workflow-usage/benchmark/2026-12-04/harness/`
- `.workflow-usage/benchmark/2026-12-04/harness.log`
- `.workflow-usage/benchmark/2026-12-04/leftovers.json`
