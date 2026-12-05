# RFS current handover

## 2026-12-05 checkpoint: #96 step 2b reviewed (coordinator Stop hook and headless analyst); step 3 next

- Step 2b (FULL, RFS-AUTO / RFS-AUTO-REVIEW, rfs96-step2b-stop-analyst): review PASS on attempt 2, no blocking defects. Attempt 1 found 4 defects (tests could start a real analyst; stuck coordinator state; timeout waited for grandchildren; per-turn use of a workflow-level gate), all fixed.
- Changed files: `tools/workflow_usage/run.mjs` (`captureCoordinatorTurn`, window self-healing), `hook.mjs`, `hook.test.mjs`, new `analyst.mjs` (counters-only brief, `claude -p --agent rfs-token-analyst --output-format json --no-session-persistence`, recursion guard, off switch, one analysis per record, 180 s process-group kill), `.claude/settings.json` (async Stop hook).
- Checks: 61/61 tests plain and with `RFS_TOKEN_HOOK=1`; a PATH sentinel proved tests reach no real `claude`.
- Live evidence: per-turn records reconcile exactly with the session (7,057,218 input tokens, 49 responses); nine real Haiku analyst reviews written, counters only, no hook errors; hook exits in about 45 ms while the analyst runs.
- Coordinator decision: the 50% coordinator root-share gate is workflow-level, so per-turn records show it unknown; the aggregate is judged in step 4.
- Low follow-up risks: two Stop hooks within about 30 ms can mis-save the window (create records exclusively); a damaged top coordinator record makes later turns return exists; `handleHook` launches the real analyst unless a test stubs launch.
- Tracker #96 stays Partial. Step 2 complete; acceptance items 1, 3 and 4 now have live evidence, but #96 is not Done (steps 3–5 and PM acceptance remain).
- Changes are not committed or pushed in this checkpoint. The coordinator will commit on branch `claude/issue-96-step-2-9qhglb` and merge to `main`.
- Trello card #96 is handled by the coordinator (connector tools unavailable to this specialist); not attempted here.
- Next: step 3 trial and rollback engine (allowlisted tunables only, per the PM 2026-12-05 self-fix decisions), then step 4 committed storage, brief and docs, and step 5 live verification.

## 2026-12-05 checkpoint: #96 step 2a reviewed (hook and stale-lock recovery); step 2b next (fresh session)

- Step 2a (FULL, RFS-AUTO / RFS-AUTO-REVIEW, rfs96-step2a-hook): review PASS, no blocking defects. Changed files: `tools/workflow_usage/hook.mjs`, `hook.test.mjs`, `capture.mjs` (stale-lock recovery), `.claude/settings.json` (SubagentStop hook only). Committed on branch `claude/issue-96-step-2-9qhglb` and merged to main (see git log).
- Checks: `node --test tools/workflow_usage/*.test.mjs` 48/48 pass (rerun by the coordinator). Reviewer checked real engineer, reviewer and backlog runs (one record each, exit 0, under 60 ms), repeat and concurrent captures (one file), skipped roles and the recursion guard, failure paths (exit 1, one stderr line, `hook-errors.jsonl`), and lock recovery. The hook fired live for the engineer run.
- Minor gaps: transcript path confined to the transcript root, not the project folder; a resumed subagent keeps its first record; a lock over 10 minutes is broken even if its owner is alive.
- Tracker #96 stays Partial, with step 2 split into 2a (done) and 2b (next). Trello card #96 created in IN PROGRESS by the coordinator (the backlog profile's Trello tool names did not match this session's connector) with one handoff comment.
- Live evidence: the hook fired automatically for all three runs of this workflow (engineer 7 responses, ~$0.27 API estimate, gates pass; reviewer 20 responses, ~$0.75, pass; backlog 12 responses, ~$0.013, 2 gates failed: over 8 responses and over 10% workflow share, the latter measured against the whole session, a known gap). Records stay in ignored `.workflow-usage/runs/` until step 4.
- Follow-up: `rfs-backlog-handoff` lists `mcp__claude_ai_Trello__*` tools but this cloud session exposes `mcp__Trello__*`; Trello actions fell back to the coordinator.
- Next (2b, fresh session): coordinator Stop-hook capture grouped by workflow ID, and the headless Haiku `rfs-token-analyst` launch after each measured run. Steps 3–5 remain open. Acceptance and PM decisions are unchanged.

## 2026-12-05 checkpoint: #96 always-on token cost gates; step 1 of 5 reviewed (continue in a fresh session)

- PM request: after every engineer and reviewer subagent run, automatically capture that run, record tokens plus a labelled API-price estimate, evaluate per-role gates and propose a fix. PM decisions: Haiku analyst after every run; tokens + API estimate; counters-only records committed under `docs/agents/usage/`.
- Step 1 done (FULL, RFS-AUTO / RFS-AUTO-REVIEW, passed on attempt 3; 41/41 tests): `tools/workflow_usage/run.mjs`, `gates.json`, `run.test.mjs`, `usage.mjs` `detail` option. Session branch `ccr-779cf729-1cpxan`; not on main; nothing wired.
- PM decisions 2026-12-05: measure backlog runs too (SubagentStop) and the coordinator (Stop hook per coordinator turn, grouped by workflow ID); Haiku analyst after every measured run.
- Step 1 merged to main `97fd5df` (both Vercel builds completed; no app change).
- Step 2 next: project `SubagentStop` hook in `.claude/settings.json` calling a hook script that reads the hook JSON (session id, agent id, agent type, transcript path), skips non engineer/reviewer roles and runs when `RFS_TOKEN_HOOK` is set (recursion guard), runs `run.mjs`, never blocks or fails the session, recovers a stale capture lock, and errors visibly on a missing transcript. Verify the hook input field names against current Claude Code docs first. Analyst call: headless `claude -p` with the `rfs-token-analyst` agent on the brief, background/async.
- PM 2026-12-05: self-fix loop with auto-trial/auto-rollback approved. Allowlisted tunables only (packet/handoff limits, engineer/reviewer tool allowlists, backlog/analyst effort, exact-row backlog packets, batched coordinator checks); trigger after 2 failing comparable runs; judge over next 3; revert and record if not met. Never auto: review/test/security removal, engineer/reviewer models, main, production. New step 3 = trial/rollback engine; former steps 3-4 become 4-5.
- Step 4: committed counters-only records in `docs/agents/usage/`, per-role brief, docs/skill updates. Step 5: live engineer+reviewer workflow check.
- Backlog handoff and Trello sync for #96 not run yet (tracker updated directly; status Partial).

## 2026-12-04 checkpoint: #88 P5 released; Verify release, live checks partly done

- Git main `a12b07d` (merge `f307f09`); both Vercel production builds READY for `a12b07d`; no migration since `5fc3f90`.
- PM choice: ship the minor P4a/P4b routing gaps as follow-up #95 (Open, Could, QUICK; Trello READY).
- PM live checks (screenshots): Staff request counted 7 days with Monday excluded; Management bell notified; reject with reason shown to requester; allowance rounding correct.
- Still to check (PM): approve; requester bell notification; Staff Shifts "Holidays approved" label; chatbot "can i book holidys?" opens the form; third login without decide rights sees no To decide tab. Then PM acceptance for Done.
- Observations: Test Manager earns 0 days (no `staff_profiles.start_date` in demo data); My requests / To decide tabs may lack an active-state style.
- Tracker #88 Verify release; Trello #88 IN REVIEW (backlog handoff run this session).

## 2026-12-04 checkpoint: #88 P3 and P4 reviewed; P5 release next (fresh session)

- **Merged at PM request (4 December):** main `f307f09` (feature commits `952d064`, `a29f61e`; no migration). Both Vercel production builds were BUILDING/QUEUED at handover; the next session must confirm READY (this docs commit triggers a newer build). No live signed-in check yet. Earlier: no Supabase or Vercel change since `5fc3f90`.
- Reviewed PASS: P3a page and form, P3b To decide tab, bell links, Staff Shifts label; P4a holiday_request, holiday_status, holiday_other (third cycle, PM-approved); P4b holiday_pending. Latest checks: lint 0 errors, test:unit 112, test:components 222, test:routes 127, build pass. Backend unchanged (1023 tests at P2).
- PM decisions today: 9 (label on Staff Shifts only; own view is #93), 10-11 (first-person rule; booking words open the form), 12 (overlap warning is #94). #93 and #94 Open, STANDARD, Trello cards in READY.
- Open PM choice: ship the minor P4a/P4b routing follow-ups (see tracker #88) as follow-ups or fix first.
- P5 steps: (1) PM follow-up choice; (2) show the PM the full diff summary; (3) done: merged as `f307f09`; (4) verify both Vercel builds READY; (5) live checks with the three demo logins: Staff request, Management bell, approve and reject with reason, requester notification, Staff Shifts label, chatbot "can i book holidys?" opens the form; (6) backlog handoff (tracker #88 to Verify release or Done after PM acceptance, Trello, comment).

## 2026-12-04 checkpoint: #88 P3 reviewed; P4a blocked after two fix cycles

- Branch `feat/88-holiday-frontend` (from main `3359333`), all work uncommitted in the working tree: P3a page and form, P3b To decide tab, bell links, Staff Shifts label (both RFS-FE-REVIEW PASS), P4a chatbot intents (BLOCKED). Nothing pushed; no Supabase or Vercel change.
- PM decisions today: 9 (label on Staff Shifts only; own view moved to new #93 weekly rota, READY, STANDARD, Trello card created with labels).
- P4a: RFS-BOT-REVIEW attempt 2 FAIL on (1) staffing questions with holiday words getting the holiday refusal and (2) named-person questions returning the sender's own status or opening the form. Stop rule reached; PM decision needed. Reviewer harness in scratchpad (not durable).
- Coordinator suggestion for attempt 3: holiday intents fire only for first-person (I, my, me) or bare requests; anything naming another person or the staff goes to existing routes or holiday_other.
- Remaining after P4a: P4b `holiday_pending` (Management), P5 release (show PM the diff, merge approval, live checks with three demo logins, backlog handoff).

## 2026-12-04 checkpoint: #88 database and backend reviewed; frontend next

- PM rule (4 December, now in CLAUDE.md): split big tasks into small steps, each in a fresh context, time-limited. Stop any local server a reviewer starts.
- Released at PM request (4 December): main `5fc3f90` (feature commit `3fe7572`). Live Supabase migration 20261204120000 applied (table, RLS on, no client grants, notification CHECK updated); both Vercel production builds deployed; live unauthenticated `GET /api/holiday-requests` returns 401; GitHub Actions migration replay and backend tests passed. No signed-in live check yet. Tracker #88 Partial; Trello #88 IN PROGRESS (no labels).
- Database (reviewed PASS): migration `20261204120000_holiday_requests_88.sql` (table, checks, overlap exclusion without extensions, RLS, no client grants) plus the `in_app_notifications` event_type CHECK now allowing `holiday_requested` and `holiday_decided` (the one non-additive change; live constraint name confirmed read-only). `verify_holiday_requests.sql` and the CI replay step.
- Backend (review A, allowance re-review and review B all PASS): `holiday_service.py`, `holiday_controller.py`, `holiday_route.py`, 57 tests in `test_holiday_requests_88.py`; permissions `request_holiday` (all roles) and `decide_holiday_requests` (Management), mirrored in `frontend/src/lib/permissions.js`. 1023 backend tests pass outside `tests/integration` (1040 total; integration needs a DB URL). Real SQL checked on local PGlite (scratchpad harness, not durable).
- PM decisions applied (plan decisions 6-8): Tuesday to Sunday counted, Mondays not deducted, Monday-only or Monday half day refused; no self-approval (403) and own requests hidden from the Management list; requester never notified of their own request; allowance cumulative by date (days earned by each holiday's last day); dates in Europe/London.
- API for the frontend: `POST/GET /api/me/holiday-requests` (GET includes allowance: earned to date, approved, pending, remaining), `POST /api/me/holiday-requests/<id>/cancel`, `GET /api/holiday-requests?status=&from=&to=`, `POST /api/holiday-requests/<id>/approve`, `POST /api/holiday-requests/<id>/reject` with `reason`. Notifications: `event_type` `holiday_requested` (Management) or `holiday_decided` (requester), `source_id` = request id. Shifts carry `holiday_approved`.
- Remaining steps, one fresh specialist each, time-limited:
  1. P3a frontend: Holiday Requests sidebar page for every role, form (dates, half days, note, counted days), My requests with cancel; allowance labelled "earned to date"; review.
  2. P3b frontend: Management To decide tab with Approve and Reject (reason required); bell links for both event types; Holidays approved label on Staff Shifts and own shifts; review.
  3. P4a chatbot: holiday_request opens the form in chat, holiday_status for own requests; review.
  4. P4b chatbot: Management holiday_pending; review.
  5. P5: explain changes, PM approval to merge (pushing the migration to main applies it live), live checks with the three demo logins, backlog handoff.

## 2026-12-04 checkpoint: #91 Done

- #91 is Done (PM accepted 4 December after a browser check of the preselect link). It adds a chatbot answer for Management on a named person's missing documents, with a Personal Documents link that preselects the person through ?staff=<id>.
- Delivery:
  - Main is at 657ea60; the feature commit is 9a4cd8c. There is no migration.
  - Both Vercel production builds succeeded.
  - Live checks with the three demo logins passed on 4 December.
  - RFS-BOT-REVIEW passed after the PM approved extra fix cycles. The name finders now share one never-a-name check, and a role word in front of a name is dropped.
- Minor gaps, with no data exposure:
  - commas around a name;
  - two-word job titles such as head chef;
  - a "my colleague asked" follow-on clause.
  - Each of these makes the chatbot ask which staff member is meant.
- Trello card #91 is in DONE.
- Not ours:
  - docs/README.md and the untracked archived-docs/agents/RUNTIME_BENCHMARK_* files come from another session and remain uncommitted.
- Open (READY): #88, #90 and #89.

## 2026-12-02 checkpoint: #85 Done

- #85 chatbot self-service is Done (PM accepted). Main af17451, no migration; reviews: backend, chatbot (two rework cycles), security (two Lows accepted as #90 and #91), frontend (one rework cycle). The chatbot now opens for every role; Staff and Supervisor get only their own payslips, shifts, missing documents and a Personal Documents link.
- Open (READY): #88 holiday requests (one coordinator rule awaits PM confirmation: a request may use days earned by the holiday's last day); #90 and #91 chatbot follow-ups; #89 email notifications (needs a provider choice).

## 2026-12-02 checkpoint: #84, #86 and #87 Done; #85, #88 and #89 planned

- #84 Done (PM accepted). #86 Done (weather and events removed; main 59bbe45). #87 Done (View for documents and payslips plus #84 page styling; main c56d535, no migration; live checks passed with the three demo logins).
- #87 follow-ups, non-blocking: Android may download a PDF from the viewer; iPhone may show page 1 only; an expired PDF link shows the storage error.
- Open (READY), in the PM's suggested order: #85 chatbot self-service (plan in docs/chatbot); #88 holiday requests (25 days a year earned monthly, calendar year, no carry-over, half days, Management approves or rejects with a reason, shifts flagged "Holidays approved"; one coordinator rule awaits PM confirmation); #89 email notifications (depends on #88; needs a provider choice).
- Only #57 is in Verify release. Pushing to main may be blocked by the auto-mode safety check, so ask the PM for "merge #N" before releasing.

## 2026-12-02 checkpoint: #86 released (Verify release); #85 planned

- #86 removed weather and events across the whole app (PM decision 2026-12-02). STANDARD tier. P1 backend review passed (917 passed, 8 skipped); P2 frontend and chatbot review passed (153 component, 61 unit and 61 route tests, lint, build).
- Git `main` 59bbe45 (PM said "merge #86"); no migration. GitHub checks passed; Vercel `rfs` and `rfs-backend` production READY.
- Live checks as demo manager: weather and events routes and `/dashboard/local-events` return 404; the 2026-11-29 management report returns JSON, CSV and PDF with no weather or events; the chatbot answers a weather question with its unknown reply.
- Tracker #86 is Verify release; Trello #86 is IN REVIEW. Open: PM acceptance; optional cleanup of unused CSS and `.env.example` keys; PM decision on deleting the provider keys from Vercel.
- #84 is still Verify release, waiting for the PM browser check and acceptance.
- #85 chatbot self-service is Open (READY) with PM decisions recorded. The chatbot does not retrieve documents and links to Personal Documents instead; a security reviewer runs on P2 only. It starts after #84 acceptance.
- Pushing to main was blocked once by the auto-mode safety check; the PM then approved the merge explicitly.

## 2026-12-01 checkpoint: #84 released, Verify release (PM acceptance pending)

- Git `main`: 572762b (merge of P1-P3) and 9e4229f (P4 notes and demo shift seed). GitHub checks passed; Vercel `rfs` and `rfs-backend` production READY.
- Supabase: migration 20261202120000 (`staff_shifts`) live through the GitHub integration, with RLS on and no client grants. Demo data (PM-approved): pay profiles for supervisor@example.com and staff@example.com added through the live API; 1,105 made-up shifts (1 Sep to 30 Nov 2026) for 17 example.com/example.invalid accounts.
- Reviews: P1 DB PASS; P2 BE PASS (the PM chose no separate security reviewer); P3 FE PASS after one rework cycle; P4 seed DB PASS. Live API checks with all three demo logins passed.
- Tracker #84 is Verify release. Trello #84 moved READY to IN REVIEW with a comment; its description still says "Open / not started".
- Open: PM browser sign-in check and acceptance. Follow-ups: P1 hardening tweaks (lock_timeout, verify-by-name), which the PM chose to defer; `hours_between` drops seconds; no token-analyst run (skipped to save PM usage).

## 2026-12-01 checkpoint: #84 P1 reviewed (session handover)

- #84 is Partial (FULL tier) on branch `feat/84-documents-payslips`.
- P1 (`staff_shifts` migration, verify script, README, snapshot, CI step) passed RFS-DB-REVIEW and is committed on the branch only.
- It is **not on main**. Merging to main auto-applies the migration to live Supabase, so merge only after P2 and P3 pass review.
- Review notes to fold in before the merge are in the plan: lock_timeout, verify-by-name, P2 rounding and the 24:00 end time.
- Next: P2 backend (see `docs/product/STAFF_DOCUMENTS_PAYSLIPS_84_PLAN.md`).
- PM decision pending: whether the backend reviewer also covers the security own-data checks, or a separate rfs-security-reviewer runs.
- Trello card #84 is still in READY. Move it to IN PROGRESS at the next handoff.

## 1 December - #81 Done (PM acceptance), #84 READY

- PM said "mark #81 done" on 1 December 2026. Recorded as acceptance including the residual risks: no antivirus scan of uploads; chat sensitive-input guard can miss unusual formats; retention purge is a separate future task; a crash mid-upload can leave one unreferenced storage object.
- Evidence: Git `main` `eae57f2` (live API sample-staff loader; backend reviewer PASS, 10 new tests, backend 993 passed, 8 skipped), earlier `50fd298` (P3-P6), `5cf1e0b` (demo logins), `3364c3d` (Verify release record). Supabase: P1 and P6 migrations live; 15 fictitious sample staff created through the live API as the demo manager with PM approval, one per role; 15 profiles, 74 documents and 74 objects in the private bucket; idempotent rerun created 0; a live signed-URL download returned the sample PDF. Sample accounts are active with random discarded passwords, so nobody can sign in as them. Vercel production READY for `50fd298` and `5cf1e0b`; `eae57f2` adds only a script and tests.
- Tracker #81 Done. Trello #81 moved IN REVIEW to DONE (labels preserved, description status updated, Result/Checked/Next/Evidence comment read back).
- #84 Staff Personal Documents and Payslips sections: tracker Open (Should, PM decisions 2026-12-01). Trello card created in READY with a description, draft acceptance criteria and labels Backend Dev, Front end Dev, Db Dev, Security Dev. Triage tier not set. Not started; depends on #81 (Done).
- Not committed or pushed; the coordinator commits. No code, database or Vercel change.

## 1 December - #81 released to production (Verify release)

- Reviewed outcome: #81 staff registration, roles and access released. Git: `main` `50fd298` (P3-P6 merge) and `5cf1e0b` (demo logins); GitHub Backend tests and Migration replay (Postgres 17) pass; both Vercel production builds READY. Supabase: P1 (`20261130120000`, `20261130120100`) and P6 (`20261201120000`) live, applied by the GitHub integration on push to `main`. Live checks: 15 roles classified, 0 unlinked or mismatched accounts, 3 managers set to Restaurant Manager, private bucket with no policies, 0 profiles and 0 documents. Live smoke (login, staff list, roles, documents panel, staff cost) OK. Demo Supervisor and Staff accounts reactivated with PM-approved demo passwords (audited); login panel lists three roles.
- Reviews: P6 DB PASS after the PM-approved loader redesign (no URL accepted, always 127.0.0.1); upload-lock fix BE PASS (`9e95b00`); demo panel FE PASS.
- Tracker #81 set to Verify release; status lines updated. Trello card handoff follows the tracker update.
- Open: (1) 15 fictitious employees, one per role, not yet seeded live (PM go-ahead needed); (2) PM acceptance of residual risks (no antivirus, chat guard misses, retention purge as a separate task, crash orphan object); (3) PM sign-in checks. Not Done until PM accepts.
- Important: pushing a migration to `main` auto-applies it to live Supabase. Treat any migration push as a live database change that needs the usual approval.

## 30 November - #8 Done

- PM accepted the numeric limits and marked #8 Done after the signed-in live check (PM-run, not observed by the coordinator). Code `444591f` and `f17f758` on main, both Vercel production builds READY, live 413 checked. Tracker Done; Trello DONE. No Supabase change.

## 30 November - #8 API limits reviewed, pushed and follow-up fixed

- PM named #8 (STANDARD, RFS-BE / RFS-BE-REVIEW, `rfs8-api-limits`). Backend shared validation module, 413 body limit, date and numeric query checks, malformed-input tests. Review PASS: 185 new tests passed; full backend suite 483 passed, 7 skipped. Commit `444591f` is on `main`; Vercel production READY for `rfs` and `rfs-backend`. Live: health 200; unauthenticated oversized booking POST gave 413 JSON. Signed-in 400 rules not live-checked. Tracker #8 and CURRENT_STATE updated; still Partial, Trello IN PROGRESS. Follow-up `f17f758` (on `main`, PM-instructed push): path-date validation on four routes and booking update 404-before-400. Review PASS (17 probes; focused 206 passed; full backend 504 passed, 7 skipped). Vercel production READY for `rfs` and `rfs-backend`; live `/api/health/` 200; signed-in 400/404 rules not live-checked; no Supabase change. Open: PM confirmation of numeric limits. Next: PM decision, then a signed-in check of the 400/404 rules.

## 30 November - #83 payment research in review

- PM named #83. Workflow `rfs83-payment-provider-research` (QUICK, RFS-SEC pair): [research](../product/PAYMENT_PROVIDER_RESEARCH.md) recommends Stripe hosted Checkout `setup` link from the chatbot plus an authorised off-session no-show charge; GoCardless ruled out. Review attempt 1 (one stall, then retry) returned one Low fix; attempt 2 passed. Reviewed; then the PM kept #83 in READY (tracker Open, Trello READY) with the provider choice deferred; #82 must not start before that choice. Docs only. PM named #8 next, in a fresh session.

## 30 November - #64 first scheduled run checked

- The 29 November scheduled research run fired and published `7ac9c44` through Issue #26 / Actions run 46250852496 (Issue #25 failed validation first; both Issues still open). Only 3 of 13 sources were read, all partially: six non-Anthropic hosts are outside the cloud environment `env_01CQpNPCRSEytAxLaqCgQoHX` network allowlist. PM to widen the allowlist and decide on closing #25/#26; then verify the 6 December run. Tracker #64 updated; still Partial. Docs-only, not yet committed. No app, Supabase or Vercel change.

## 27 November (night) - #73 done, artifacts untracked

- PM named #73. Workflow `rfs73-untrack-artifacts` (STANDARD): 6,561 root node_modules and 38 .pyc paths untracked in `dc9e93c` (files kept on disk). Fresh export passed npm ci, frontend 35/101/14, lint 0 errors, build, tools 56/57 (1 known skip), backend 298 passed. Independent automation review passed; coordinator confirmed both Vercel production builds READY on `dc9e93c`. Tracker Done; Trello #73 created in DONE (no prior card). Root package.json dotenv/lucide-react are unused (not changed).

## 27 November (night) - #17 done, retraining stays offline

- PM decided in-app retraining is not needed. Workflow `rfs17-offline-training` (QUICK, docs only): PRD 9.3 step 5 and the section 10 audit line now say retraining is an offline maintainer step; ARCHITECTURE.md documents the offline command, what it reads/writes and model rollback. Independent backend review passed (6 tests; live GET/POST `/api/demand/train` 404, health 200). Tracker and MoSCoW say Done; Trello #17 moved to DONE. Documented command not run end to end (it overwrites the model).

## 27 November (night) - #68 --next --save and fresh-session action 10 measurement

- Workflow `rfs68-next-save` (fresh root session, QUICK): automation engineer added `packet.mjs --next ... --save PATH` (writes the derived packet input only after validation; refuses existing files and input paths); independent automation review found no defects (32/33 tests, 1 known Windows skip; directory-form `node --test tools/agent_workflow/` failure is pre-existing at `eaf4b40`). Backlog handoff updated tracker #68 and actions rows 9–10; Trello #68 commented, stays IN PROGRESS. #68 stays Partial.
- Action 10 measured: restricted reviewer first response 17.0k (was 50.5k), restricted backlog 25.6k with 8 responses (was 49–50k); unrestricted engineer 49.9k. `--save` produced reviewer and backlog packets with zero rejections.
- Usage record `rfs68-next-save` in `.workflow-usage` covers only the first root prompt (root plus engineer) because `--prompt` was set; it could not be refreshed with a wider window under the same ID, so per-stage figures were read directly from subagent transcripts. Token analyst not run on the incomplete record. Next: PM decision on actions 11–12; repeat action 10 measurement over later workflows.
- PM approved actions 11–12; workflow `rfs68-actions11-12` (QUICK, docs/skill only) adopted them in the backlog-handoff skill, task-packet guide, team workflow doc and the CLAUDE.md #68 bullet; independent automation review passed; tracker and actions rows 11–12 say adopted, measurement pending; Trello #68 commented, stays IN PROGRESS. First measurement under the rule: backlog step 10 responses (target at most 8), first input 25.3k; restricted reviewer 17.3k first input. Next: measure again in a fresh delivery workflow.

## 27 November (late) - #68 per-stage workflow analysis

- PM stated #68's goal is to learn where the workflow should improve. Per-stage token split of the seven Claude Code workflows written to [workflow improvement findings](WORKFLOW_IMPROVEMENT_FINDINGS.md); actions 10–12 proposed in the optimisation actions table; tracker #68 and `CURRENT_STATE.md` updated. #68 stays Partial.
- Findings committed as `266f6f6`. PM approved the action 10 trial: workflow `rfs68-action10-allowlists` (automation engineer, independent automation review passed, backlog handoff) added `tools:` allowlists to the backlog and seven non-design reviewer profiles; Trello #68 commented, stays IN PROGRESS. Backlog first response 25.6k versus 49–50k before; reviewer still 50.5k in this session. Commit and push awaiting PM confirmation. Next: measure restricted roles in a fresh-session workflow. The `--next` input-saving change was not started (backlog packet rebuilt with `buildNext`; one briefing-length rejection).

## 27 November (evening) - #76 done, first fresh-session #68 run

- **#76:** STANDARD. Backend engineer (Sonnet) then independent backend reviewer (Opus), which passed first time. A shared helper returns `INTERNAL_ERROR` with a generic message and logs the exception; 11 sites fixed; 12 new tests; full backend suite 298 passed, 7 skipped. Committed `311a41e` and pushed to main. Both Vercel production builds READY. Live `/api/health/` 200 and unauthenticated `/api/demand/stats` 401; live 500 body not forced. PM accepted; tracker Done, Trello DONE.
- **#68:** `rfs76-generic-500s` captured closed and refreshed after the analyst review. Average input check met; root share 50.9% narrowly missed. Actions 7 and 9 in [optimisation actions](TOKEN_USAGE_OPTIMISATION_ACTIONS.md).
- **Task selection rule (PM, always follow):** In Review first to completion, then most urgent In Progress; never READY unless the PM names it (`2e282a7`). #70 PM-accepted and Done (`63cce84`).
- **#68 action 9:** `packet.mjs --next` (`c08791c`, independent review passed, 55/56 tool tests, 1 known skip). Measured as `rfs68-packet-next-stage` in the continued root session (label says fresh in error). Follow-up: save the derived packet input. #68 stays Partial.
- **Unchanged:** Supabase schema and data; no manual deployments.

## 27 November (end of day) - security fixes, backlog additions, #72 done, #68 baselines

- **Done and PM-accepted:** #62 (`81fc97a`), #7 (`6b0c0a7`, live headers verified with curl), #78 (`8fdefa4`), #79 (`13a205c`), #72 (`40667d8`). Vercel production builds READY for each code push. Trello cards in DONE.
- **Weekly research:** Claude cloud task `trig_01NZtKftsTFaFk15czirQGJr` replaces the ChatGPT task (turned off by the PM). First run 29 November; verify under #64.
- **#68:** four Claude baselines captured and reviewed by the token analyst; actions 7 and 8 added to [optimisation actions](TOKEN_USAGE_OPTIMISATION_ACTIONS.md). Next: fresh root session per workflow, then re-measure.
- **Backlog:** #76, #77, #80 (review follow-ups), #81–#83 (PM chatbot staff/booking workflows and payment research). PM rule added: pick In Progress before READY.
- **Open PM decisions:** listed in [CURRENT_STATE.md](CURRENT_STATE.md).
- **Unchanged:** Supabase schema and data; no manual deployments.

## 27 November - Codex to Claude Code runtime migration (#72)

- **Code:** published to GitHub main as `c6ba015` (27 November) after independent RFS-AUTO-REVIEW passed on attempt 2. Both Vercel production builds reached READY; no application code changed. `AGENTS.md` was renamed to `CLAUDE.md`. `.codex/` was removed in favour of `.claude/agents/` (20 subagents). Skills moved to `.claude/skills/`. The routing table, team registry, `packet.mjs` and the usage collector, capture and history tools were ported, along with their tests.
- **Checked:** 53 tool tests, 52 pass and 1 skipped on Windows (symlink `EPERM`, which also fails on unmodified main). A live transcript capture reported observed coverage.
- **Next:** Trello #72 card is in IN PROGRESS with review comments. PM setup actions below, then move the weekly task.
- **PM decisions (made):** keep both GitHub apps with Claude taking precedence; move the weekly task to Claude; use the most efficient model per task (applied).
- **Verified later the same day:** fresh-session subagent loading (Haiku/low as pinned) and Figma read from Claude Code.
- **Blocked on PM:** install the Claude GitHub App; add the GitHub connector at claude.ai as `vale2015`. Then create the Claude cloud task (Sundays 10:00 UTC, Sonnet 5.5) and disable the ChatGPT task in the same step.
- **Unchanged:** Supabase, Vercel, application runtime AI, the knowledge-refresh workflow.

## 25 November - Connected Figma workspace and documentation publication

- The PM designated the existing [RFS Figma file](https://www.figma.com/design/vPKrtyR0JhVRLpyThwLtzm/RFS---Restaurant-Forecasting-System?node-id=206-414) as the project UI design workspace. Connected-session file reads and writes passed. Original page 0:1 is now 01 Original research and UI with all 106 top-level items preserved. Page 206:413 is 02 Current product UI; it is created but has no new screen layouts. Page 206:414 is 03 UI foundations with shared paint/text styles and reusable UI assets.
- [FIGMA_FILE_REGISTER.md](../design/FIGMA_FILE_REGISTER.md) and [FIGMA_SYNC_STATE.json](../design/FIGMA_SYNC_STATE.json) record the exact live IDs, source references and next steps. Navigation set 208:462 supersedes deleted 207:454. Added mascot 213:611, notification icon 213:614, account controls 213:615, header action 213:621 and assistant panel 213:623; the discrete mascot image came from the repository, not a flattened screen capture.
- #71 is Partial. Next inspect foundations before further construction: the assistant launcher row needs fit review after adding its mascot; field/KPI/notice text and chart internals need fill/resize review; full visual QA, current desktop/mobile frames, prototype journeys and separate VS Code Codex MCP authentication remain open. Do not blindly replay construction records. The Figma connection is not an automatic code synchronization service.
- The PM requested the presentation updated first, then all project documentation committed to main. Updated the existing plural-named RFS_Agentic_Workflows.html with connected Figma status and current seven specialist/reviewer pairs; preserved the dated interactive prototype and embedded image bytes. The PM asked that the documentation describe the connection and current UI workspace; it does not claim unfinished screen work is complete.
- The local checkout returned with merge of published b77f07d into local 0be0cca in progress. Documentation content preserves local Figma work, published agent implementation and the longer local diagram QA evidence. Git index writes fail with Permission denied, so the local merge is still unfinished; publish a documentation-only successor to the verified remote head through the connected GitHub service, preserving its existing tree. Backups are in ignored .workflow-usage/docs-merge-20261125. Exact main readback and any automatic Vercel result are reported separately. No Figma, app runtime, database or manual deployment mutation is required for this documentation step.
- Focused agent workflow regression: 28 of 29 tests passed; the remaining test could not create its symlink fixture because Windows returned EPERM. The existing workflow tools are unchanged by this documentation update. No full-suite pass is claimed.


## 24 November - Diagram redesign and agentic documentation

- PM requested every Additional Documentation diagram redesigned and consolidated, then added diagrams explaining all development agents. #70 contains 33 editable diagrams.net/SVG pairs: architecture 9, sequence 8, historical research 8, historical Gantt 1 and agentic development 7. Entry point: [gallery](../diagrams/index.html), [catalogue](../diagrams/README.md).
- All 34 original images/backups move under archived-docs/diagrams/originals with checked SHA-256 inventory. One ERD backup retains its original local CRLF bytes; archive attributes prevent conversion. Preserve the archive. Research remains historical; current technical diagrams cite the unchanged application baseline and agentic diagrams cite published a272406 definitions.
- Independent QA passed after one editable-source correction cycle: 33 pairs, 1,174 labels, 289 groups, all 149 relationship arrows attached, independent 298-endpoint movement checks, 388 local links and 34 archive hashes. [Verification](../../archived-docs/diagrams/VERIFICATION.md). Native editor roundtrip and live browser interaction remain untested; PM visual acceptance remains open, so #70 is Verify release.
- The original Windows execution environment became unavailable after final QA. Reviewed sources were retained in a private [review and download page](https://chatgpt.com/space/page_951915d5871881919d16271d9ad4f35d), then recovered for publication. PM explicitly chose GitHub main on 24 November after the automatic upload review requested destination approval. This publication is built on current remote main and preserves its newer unrelated agent/tool/docs work. No synchronization of the now-unavailable Windows checkout is claimed.
- Git publication/readback is separate from Vercel; no runtime code, Supabase migration, restaurant data or manual deployment changes. Token telemetry was unavailable in the earlier capture; no zero-usage, savings or billing claim is made.


## 23 November — agentic source published after repository authorization

- The PM approved installing ChatGPT Codex Connector for only vale2015/RFS. GitHub UI and connector readback verified selected installation 184939334; a branch write succeeded. The previous integration-access blocker is resolved.
- Reviewed source is on main at [952af98](https://github.com/vale2015/RFS/commit/952af986d11b75423b709201be264fc27144a153). Start with [RFS_AGENTIC_ARCHITECTURE.md](RFS_AGENTIC_ARCHITECTURE.md), then [CURRENT_STATE.md](CURRENT_STATE.md) and [ordered evidence](../../archived-docs/agents/RFS_AGENTIC_IMPROVEMENTS_2026-11-22.md). The large tracker/handover receive these concise new entries while their original historical bodies are preserved.
- Trello steps 1–5 are applied and independently verified: 68 unchanged numbered cards, 231 assignments, one empty first Open list and six EPICS indexes containing 163 memberships; 74 cards/six lists read back. All 29 workflow tests, 21 additional epic cases and deterministic replay passed. Manual Notes retention is instructions-only evidence. Step-5 comment on [#58](https://trello.com/c/OyAxkOHl) was read back as action 6b04014dcf84b44ec8eb6130.
- #58 remains Partial for full-team PM acceptance. #68 remains Partial for comparable measured savings, activation and adoption. Usage is unknown, not zero; the existing analyst review is retained without a recursive analysis loop. No Windows checkout, restaurant application, database or manual deployment change is included.
- Next: independently read back the final published file identities and tracker/handover insertion, keep Trello #58/#68 in progress, and deliver the architecture location and refreshed update package. A Git push does not establish a Vercel deployment.


## Current #68 efficiency actions

- PM requested usage analysis and authorised necessary action. Start future project work from CURRENT_STATE.md, the active tracker item and .agents/task-packet.md; retrieve history on demand. All edits stay in the original VS Code checkout.
- Added capture.mjs: one command collects, updates history and saves a sanitized analyst brief, with four summary lines. Separate collector/history commands remain diagnostic paths. Independent QA passed25 checks/zero skips; link, unknown-data and derived-write recovery cases passed.
- Bounded excerpts, approval-preserving batching and one analyst call per meaningful workflow are now explicit. Models, required permissions/QA and source-of-truth rules are unchanged. This does not remove existing loaded context or prove savings.
- Quantified three-slice analysis and current analyst review are private under .workflow-usage/. Shared action plan: TOKEN_USAGE_OPTIMISATION_ACTIONS.md. #68 stays Partial for comparable baselines and adoption evidence. Workflow ID rfs68-efficiency-actions; refresh this ID to include analyst/publication overhead.

## Current presentation update checkpoint

- Recovered RFS_Agentic_Workflows.html from the existing Create Agentic Presentation chat into docs/presentations/ in the original VS Code project. That file is the maintained local presentation source.
- Added token analyst to both diagrams, all ten roles, private workflow ledger/flags/reviews, model routes and truthful activation/baseline limits. Retained the sample app as a dated19November prototype; replaced its private Library pointer with a public research-source link. No private usage counters are embedded.
- Implementation self-checks and independent gpt-6.1-terra/high content/visual review passed. Original script and two embedded images are byte-identical; anchors/ARIA targets resolve. Coordinator desktop1280 and mobile320 checks passed after one mobile-table layout fix; keyboard horizontal scrolling works and viewport override was reset. No application/API/data change.
- This workflow is recorded as rfs68-presentation-update, category presentation-docs. One descendant exposes only cumulative usage, so coverage remains Partial and unknown tokens are excluded. Analyst review is saved locally; final counter refresh includes its overhead. #68 remains Partial for comparable baselines/adoption.
- A hidden local preview serves only docs/presentations on port18767 (PID20404), with the updated token section retained as a browser deliverable. The HTML also works as an offline file. Verify Git/build status separately at handoff.

## Current #68 usage history checkpoint

- PM clarified that usage must be recorded per workflow and the dedicated analyst must flag measured improvement opportunities. All edits remain directly in the VS Code project.
- Added history.mjs and history.test.mjs: stable IDs, refresh without duplication, shared-thread/window overlap protection, safe locking/atomic ledger, readable USAGE_HISTORY.md and OPTIMIZATION_FLAGS.md in ignored .workflow-usage/. Two real records are present.
- Independent QA passed23 checks/zero skips after fix cycle1 corrected unknown-derived-uncached validation. Dedicated gpt-6.1-sol/low analyst reviewed flags; saved review recommends complete comparable measurements, smaller contexts and concise coordinator handoffs. No measured saving/billing claim.
- #68 remains Partial for comparable baselines/optimization adoption. Reporting runs during coordinator handoffs; automatic hooks and fresh named-profile activation remain unverified. Record Git publication/build status separately at handoff. See [runbook](TOKEN_USAGE_ANALYST.md).

## Current #68 workspace and token analyst checkpoint

- PM requires all further edits directly in `C:/Users/valer/OneDrive/Desktop/DissertationApp/DissertationApp`; do not edit isolated copies or create worktrees. Clean original main was fast-forwarded to published5a7a4ab, then pending token-agent files transferred with hash checks.
- #68 Partial: local usage collector, task-model profiles and dedicated analyst instructions exist. Independent QA passed all seven tests, syntax and five TOML profiles; no blockers. Bounded gpt-6.1-sol/low analyst completed; local refreshed counters include overhead. Implementation b42384c is published on GitHub main and present in the VS Code checkout; private reports are ignored. No application deployment is required for these local tools. No automatic hooks or measured savings claimed.
- Measurement starts mid-workflow at2026-11-20T14:35:29Z; earlier work excluded. Reports remain ignored in `.workflow-usage/`. See [runbook](TOKEN_USAGE_ANALYST.md).

## 20 November current task handoff

- #69 registration UX is Done: PR23 merged d671f71, production/preview Ready,51 self +83 independent checks/lint and independent UX clear; fictional desktop/320px and read-only live shortcut passed. No real draft confirmation/cancellation or account creation.
- PM selected #68 next: model selection per development task and per-workflow token reporting. Implementation starts by checking actual supported telemetry/configuration. Do not invent token counts, treat quotas as spend or claim app-model changes. Preserve sequential specialists and independent QA.


## 20 November active registration-usability follow-up

- PM requested #69 after a screenshot showed duplicate registration review, ambiguous roles and disabled confirmation without guidance. Highest active chatbot priority; #54/#55/#65–67 remain historically Done.
- Independent UX pre-review completed; frontend implementation is underway. Use fictional component fixtures for registration visuals and preserve the PM's real pending draft. No live registration, draft cancellation or password change for this UI work.
- See [scope and verification](../../archived-docs/chatbot/STAFF_REGISTRATION_UX_2026-11-20.md). Required sequential next steps: independent QA/UX, then source/build and desktop/320px release checks.


## 20 November final chatbot release closure

- #54/#55/#65/#66/#67 are Done. PM explicitly accepted the tested workflow and authorized final #67 completion. Final app commit b29ca52 removes only the Staff Management sidebar entry; in-chat controls and guarded recovery remain.
- Independent navigation QA passed78 tests/lint; prior model QA passed87 tests plus independent live HTTP inference. Coordinator browser production inference passed before this one-line change; unchanged model/API/configuration evidence remains valid.
- Both b29ca52 production builds are Ready. Desktop/actual320px, keyboard Enter/cancel/Escape focus, retained embedded staff controls, manager recovery access and all12 read-only production checks passed. QA6/8 inactive; no pending draft or extra report save. Viewport restored to1280x720.
- Weather briefly showed a safe unavailable fallback, then returned current conditions on the final release. No continuous optional-provider availability claim. Chatbot is an intent classifier for existing actions, not general-purpose generation.
- Final record: [verification](../../archived-docs/chatbot/MODEL_VERIFICATION_2026-11-20.md). This chat outputs/rfs67-final-staff-navigation.jpg and rfs67-final-navigation-320.jpg show the result. #68 remains Open/research complete; no new task was picked up. Original checkout should remain clean through Git synchronization, not document copying.

## 20 November chatbot authentication recovery (supersedes earlier model hold)

- PM saved a fresh token and added Preview/Production; metadata checked without decryption. Fresh preview dpl_ALDcerWrDGxg4QsiBmoGzbF1bCsy is Ready on 9d33aa4 (app tree equal to main 359cfc5).
- Demo manager sent nearby happenings; assistant returned four events. That phrase is unknown to the deterministic classifier and uses the model-backed route. One harmless live inference; no scoped model-failure logs. #65/#66 Done: independent87 tests plus fresh-session HTTP inference passed; coordinator browser matrix passed. #67 production activation/final acceptance is in progress.
- Production e4d4d0e builds are Ready; actual inference and all12 read-only smoke checks passed. Optional weather returned its safe unavailable fallback; no continuous weather-availability claim. PM explicitly accepted the tested workflow and authorized final #67 completion on 20 November. Parent #54/#55 stay Partial until the one-line sidebar removal passes independent review and production verification. No QA account was reactivated, no report saved, no schema/model/plan changed. Existing two-report and cleanup limits remain.
- Original OneDrive checkout is now clean on published main; synchronize accepted updates through Git rather than copying uncommitted documentation into it.
- See [current verification](../../archived-docs/chatbot/MODEL_VERIFICATION_2026-11-20.md). Screenshot: this chat outputs/rfs65-model-success.jpg. Do not repeat old unchanged-auth troubleshooting.

## 19 November VS Code checkout reconciliation

The original OneDrive checkout showed 25 Source Control entries across 23 distinct files, based on older main f1169c6. Pending application/dependency/SQL work is already published or superseded by reviewed main 6ae1ebb; do not redeploy those older drafts. Remaining historical publication and #61 wording corrections are preserved in this documentation update. The complete original files and staged/unstaged patches were backed up in this chat workspace before aligning the original checkout. No migration, model configuration or restaurant data change is required. Chatbot priorities and model hold are unchanged.

## 19 November workflow-efficiency research

- PM requested an architect/AI review of token usage and workflow execution, including Linear/n8n, and instructed committing/pushing the resulting work.
- #68 is Open: [research and architecture proposal](../../archived-docs/agents/TOKEN_EFFICIENCY_WORKFLOW_PLAN.md) complete, implementation/measurement not started. Current baseline has no trustworthy per-task token/cost export. Propose compact task packets, evidence reuse and deterministic coordination before optional single-tool pilots.
- Chatbot #65 → #66 → #67 remains first. No tool installed, account connected, live AI call made, schedule enabled or workflow rules replaced by this research. New tool/cost/backlog migration decisions remain for PM review.

## 19 November PM priority override

Chatbot completion takes precedence over all other work: #65 authentication → #66 independent live AI verification → #67 release acceptance and parent closure. These are Open/READY work packages for #54/#55, not new completed features. The earlier configuration hold remains until deliberately resumed. See [ordered plan](../chatbot/CHATBOT_BLOCKER_RESOLUTION.md). Other task statuses are preserved; necessary chatbot safety/release dependencies are included.

## 19 November #54 working checkpoint (supersedes older state below)

- **Current status:** #54 remains Partial / Trello IN PROGRESS. The PM chose to keep model verification blocked for now. No unchanged-auth retries, sidebar removal or Done claim.
- **Publication:** main c2efc072addb68423c7d3876cfed19659dcfa9c9 includes reviewed app changes through PR #21. App files match preview a6304f7. Both production builds are Ready with normal aliases; all 12 read-only production checks pass. Root pushed review branches only; main merges were observed separately.
- **Repository:** isolated checkout: C:\Users\valer\Documents\Codex\2026-11-19\referenced-chatgpt-conversation-this-is-an\work\chatbot54, branch codex/chatbot-staff-workflow-20261119. Original OneDrive checkout has older uncommitted staff drafts and staged docs; preserve it.
- **Database:** existing migration 20261112120000 matches reviewed SQL, columns, constraints and indexes; RLS/privileges are private. Do not apply it twice. No new DDL was needed.
- **Verification:** current-main CI 44573126364 passed 262 regular tests (7 DB cases intentionally isolated) and 16 PostgreSQL 17 checks with zero skips. Frontend passed 31 unit, 95 component and 14 API tests. Independent QA/security/frontend-AI/diagnostic reviews passed their scopes. Live registration, exact identity, reviewed name/role edits, secure confirmation, cancellation, duplicate/invalid correction, recovery/retries, supervisor/staff denials and preserved controls passed. Desktop keyboard and actual 320px review/duplicate/cancel/inactive-account-edit checks passed.
- **Cleanup COMPLETE:** QA accounts 6/8 are inactive/session_version2; old 4/5 remain inactive2. The prior staff session is rejected. Only two new QA accounts exist, two cancelled drafts are cleared, no manager draft remains, and each of five completed QA actions has one audit. Random passwords were never saved and are discarded. Do not reactivate these accounts. Guards/evidence: thread work/qa54-account-cleanup.json and outputs/rfs54-cleanup.json.
- **Reports:** approved saved reports 23/24 preserve 7/10 days for 2026-11-29. Fresh PDF/CSV and saved CSV downloads pass; ten-day export has ten dates through 2026-12-09. Records remain under normal retention; no further saves are authorized by that two-report approval.
- **Model:** harmless inference returned HTTP401 / Cloudflare10000. Account-ID shape and whitespace/quote checks pass. PM confirms values/account/Read+Edit permissions. No token was tool-decrypted, stored value changed, model swapped or plan upgraded. PM declined a fresh token for now. Resume after a deliberate configuration/credential change and new build, with secrets out of chat.
- **Other tasks:** #21 is Done in PM-approved demonstration scope (31 labelled synthetic actuals; genuine validation remains #61); #29/#56 are Done. Preserve those outcomes and the Result / Checked / Next / Evidence comment template.
- **Resume gates:** resolve/retest inference, final release review/PM acceptance, then remove/verify sidebar and update tracker before Trello Done. See docs/chatbot/STAFF_CHAT_VERIFICATION_2026-11-19.md and MODEL_AUTH_DIAGNOSTICS.md. Board snapshot: 40 Ready, 15 In progress, 0 In review, 8 Done; re-read before future work.

Updated: 19 November 2026 (Europe/London). This is a continuity checkpoint, not proof that external services are healthy; reconcile it with current evidence before acting.

## Current objective

The Product Manager resumed chatbot [#54–55](../product/IMPROVEMENT_TRACKER.md) and then asked to continue the Trello IN REVIEW tasks. The report-calendar/fresh-chat slice is on GitHub `main` and both production projects reached READY; wider #54–55 work remains Partial. The three IN REVIEW tasks #21, #29, and #56 were audited but not marked Done. Preserve the local, uncommitted #54 backend/migration work; do not apply its migration or remove Staff Management navigation before parity checks.

## 16 November login and #54 checkpoint

- The login page/form now have a scoped light-card/navy-red visual refresh and a collapsed demo-access disclosure. The authentication endpoint and role redirects are unchanged. Independent UX was source-only; independent QA passed 3 login, 53 component, 19 unit, and 7 route tests, lint (zero errors, one existing warning), diff checks, and a separate-output webpack build. The default Turbopack build stalled. Browser inspection failed because the UI tool captured the wrong window and its in-app browser could not reach localhost; desktop/mobile rendering and authenticated login remain unverified. Check Git publication and Vercel deployment separately before claiming the login slice is live.
- #54 has a backend-only, uncommitted draft: `backend/app/api/staff_route.py`, `backend/app/controllers/staff_chat_controller.py`, `backend/app/services/staff_chat_service.py`, `backend/app/services/staff_service.py`, `backend/tests/test_staff_chat_actions.py`, and `supabase/migrations/20261112120000_staff_chat_actions.sql`. The implementer reported six focused tests and a prior 229-test backend suite passing. Independent QA, real PostgreSQL replay, migration application, frontend conversation and release checks remain open. The Supabase CLI was unavailable; the migration file is a local fallback, not an applied change. Do not stage these files with the login work.
- #55 fresh-chat correction: the typed “start a brand new chat” command and New chat control reset transcript, report context, and embedded staff workspace without a model call; weather is not duplicated on reopen. Independent QA passed 20 unit, 10 route, and 60 component tests and targeted lint. A signed-in demo manager verified New chat reset in protected Vercel preview. This does not establish Cloudflare model health.
- The PM then requested an in-chat report calendar after a live date-only follow-up fell into the model-unavailable fallback. The #54–55 frontend change opens an inline calendar for undated report requests and submits selected or typed dates deterministically; it preserves 10-day generate/save/download horizons and keyboard focus. Independent final QA passed 20 unit, 10 route, and 60 component tests plus targeted lint; AI-routing and UX reviewers cleared the initial horizon/focus defects. Repeated local builds failed for OneDrive/sandbox filesystem or path reasons; stop retrying that path. Frontend feature commits `c7c7a24` and `8e2cce5` were pushed to `codex/chatbot-report-calendar-20261117` and fast-forwarded onto local `main`; verify exact GitHub publication separately. Frontend preview `dpl_HdZdoFCf3bFRoBTnVbA7NMoiqFJS` and unchanged-source backend preview `dpl_AFJBhCYUpGJziNZRA3ivbbAGyALm` are READY on the latter. In the protected preview, a signed-in demo manager opened the calendar, generated a report for 2026-11-29, verified the 10-day horizon, and received an unavailable-data response with retry calendar for typed 2026-06-15 instead of an AI-unavailable error. The current-day visual contrast fix is visible. A 320px visual check, production release, restricted-role checks, full staff workflows, and real model health/privacy remain open. No Supabase mutation occurred.
- Publication readback on 2026-11-17: GitHub `main` is `ba191fdd0fb01fb343b7428f7b3ac5ec8214c0c1`; frontend production `dpl_Br8vGVLQud9pmzKq96n97mqjKphp` and backend production `dpl_8JBEpJDYnR8mFhwd6wATs5YUCTxx` are READY on that SHA. The authenticated report check was in protected preview, not production. #54–55 remain Partial.
- IN REVIEW audit on 2026-11-17: #56's seven access tests passed and the latest production runtime error/fatal queries were empty, but live npm audit could not reach the registry and the production browser failed to attach; restricted-role regression and PM acceptance are open. #29's 25 representative component/page tests passed, but live manager/restricted-role layout review is open due to browser failure. #21's read-only Supabase aggregates show six demo actuals and no manager-entered served-cover actuals; six forecasted service days have passed without genuine actuals. No production data was changed. All three remain Verify release / Trello IN REVIEW. The tracker records full evidence and gaps.
- Later on 2026-11-17, the protected preview browser reattached: the demo manager navigated Dashboard → saved Reports → report #2 view → Settings with the shared shell present. This is not production or restricted-role verification. A bounded repeat `npm audit` still hung without a result. The PM requested an output comment on each numbered Trello ticket from every sequential role, including incomplete work. `ticket-comment-handoff` and references from every role, `AGENTS.md`, and board/team workflow docs were published to GitHub `main` at `f1169c6270abeb3d07e62f62d468e691aaa7e753`; both Vercel production builds reached READY on the same SHA without app-code changes. Comments on #21/#29/#56 were posted and read back. An independent QA agent found no blocking process issue and posted/read back its own #58 comment; the coordinator also posted/read back a distinct #58 status comment. #21/#29/#56 and #58 remain unfinished.
- Separate #54 model issue: Vercel frontend environment names are present but do not prove live inference. Recent runtime log/error queries returned no entries because the model catch masks the error category. Independent evaluation found ambiguous manager text could carry staff names/phone numbers to Cloudflare; backend records are not sent. Review that privacy boundary and add safe diagnostic metadata before claiming the model works. Do not print or decrypt Cloudflare credentials.
- Local `main` was `75b384150ec38fb172e7fc4e3cbe1343c0f7924c` before the login work. Check Git and external services afresh before claiming a later release. The root README has not been changed for this login request.
- Login source and status commit `90ee014b64d18e51896a7a073680604e562421a8` was pushed and read back on GitHub `main`. Vercel frontend production deployment `dpl_3QTeX19VUR7dHjy1dzm629P59qWu` reached READY on the same SHA, with aliases attached and no errors in the initial one-hour runtime query. Browser rendering and an actual authenticated login are still unverified. No #54 backend code or migration was pushed or applied.
- The later mascot follow-up changed `frontend/src/components/auth/loginForm.jsx`, its test, and `frontend/src/app/login-redesign.css` to place the existing mascot beside the welcome title with a smaller mobile size. Three focused and 53 total component tests, lint (zero errors/one existing warning), and diff checks passed. Two local webpack builds failed with Windows/OneDrive `EPERM`, but Vercel production builds succeeded. Commit `ae149e556b64de7ca0bc1fcfca409b6091d14d99` is on GitHub `main`; frontend production deployment `dpl_D9X1GfJFHNfYvByMyKBCaWWiJUEX` reached READY on that SHA. A live desktop browser screenshot showed the mascot beside “Welcome back”; mobile and authenticated sign-in were not verified. The initial 30-minute frontend error/fatal runtime scan had no entries. The subsequent documentation-only main commit `6b109f328ad0cb96e2a1eecc8bb6e98fd655640a` automatically produced frontend `dpl_Be6Ay2mko1J14ve9oCTg5LHpJdcP` and backend `dpl_Ba1unEFRAKZ6EtovHuSf14sWGBw1`, both READY on unchanged app code. At that check the public alias served the newer frontend build; later documentation pushes may supersede it. No backend source, Supabase migration, or production-data change was made for this follow-up. #57 remains Partial.

## Completed in this checkpoint

- Imported the supplied source register and implementation guide into `docs/knowledge/`, and the context memo into `docs/agents/`.
- Added a knowledge-base entry point and links from the documentation index and agent guide.
- Added root agent instructions to read the entry point and handover, treat research as untrusted evidence, and keep PM decisions authoritative.
- Confirmed the existing weekly task is web-based; the PM approved unattended publication of validated research outputs only, chose `docs/knowledge/html-output/index.html` as the stable public review file, then chose to keep unattended writes off until a separate limited GitHub Issue account is available.
- On 10 November, the PM changed that choice: use the existing `vale2015` GitHub account and restrict the trusted publisher's output to the knowledge base. The verified owner identity is login `vale2015`, numeric ID `147600089`. This cannot restrict the connected owner's other repository actions; no repository-wide ruleset was applied because the same owner needs to keep updating app code.
- Added the thirteen-entry machine-readable source registry, initialized canonical JSON records and an empty HTML page, implemented the deterministic publisher with focused tests, and drafted a trusted-main, Issue-triggered GitHub Actions publisher. See [the current runbook](../knowledge/AUTOMATION_RUNBOOK.md).
- Refreshed the main README with a research-workflow diagram and explicit installed-versus-unverified boundaries. The docs index, agent and architecture guides, knowledge entry point, and historical source/guide notices now point to the same-account runbook. Independent documentation QA found no broken local links or unbalanced Mermaid fences; the diagram was not visually rendered. No app runtime or database code changed.

## Historical #64 publication and verification

| Area | Current evidence |
| --- | --- |
| Checkout | The manual research publication reached `main` as `6611ce1bd324d53e6f73ed96fb5ebe659bdea0fc`; the exact remote commit was read back on 12 November. Recheck remote main before further work. |
| Tests/review | Prior documentation QA passed. The manual input passed isolated publisher validation (`coverage: partial`, two changed records), nine focused tests, and independent security/QA review before submission. The live Actions publisher and its tests succeeded; 13 registered results and matching JSON snapshot IDs were read back. Actionlint, browser rendering of the HTML, a complete source baseline, scheduled execution, and fresh-context recovery remain open. The owner's broader GitHub permissions remain a known risk. |
| GitHub | [Issue #19](https://github.com/vale2015/RFS/issues/19) triggered [Actions run 43206462552](https://github.com/vale2015/RFS/actions/runs/43206462552), which completed successfully and published exactly the four allowlisted research files at `6611ce1bd324d53e6f73ed96fb5ebe659bdea0fc`. The connector cannot create or close Issues (403); the PM approved browser submission and closure. GitHub read-back confirms #19 closed as completed. This was a manual scan, not a scheduled run. |
| Trello | [#64 card](https://trello.com/c/rMCYDpwB/63-64-install-the-rfs-research-knowledge-base-and-automatic-agent-recovery) remains IN PROGRESS; its same-account scope, criteria, and publication evidence were read back on 10 November 2026. |
| Weekly automation | The PM confirms **Refresh RFS knowledge** is a web task. Its current prompt, ability to submit an Issue without direct file edits, and actual completed run remain unverified. Do not create a duplicate or claim the schedule is proven. |
| Persistent HTML/snapshot | A manual **partial** scan reached all thirteen entry pages and published two attributed vendor observations, zero opportunity proposals, and matching snapshot `34c181b6fb882e0c98949deda9d1d8f8950a4e7c32b537c10191b90cdd01e47a`. The generated HTML is on `main`, but rendered browser review remains unverified: the in-app browser timed out on localhost. The HTML has no opportunity cards because none were proposed. |
| Vercel/Supabase | The README/knowledge documentation commit `6f9f61d` automatically produced frontend deployment `dpl_9xVot3baRS3yfj2AaCTTBf3fWQ5e` and backend deployment `dpl_DczMPLA5r7RbmN3UMJqx2XDC11o1`, both production READY. No app runtime code, migration, production restaurant data, or manual deployment changed. Further knowledge-only commits may still trigger Vercel builds. |
| PM acceptance | The PM approved the same-account route on 10 November 2026 with a knowledge-output-only publisher workflow. This is not a restriction on the connected owner's wider GitHub permissions. No research finding is approved as an app feature, and no actual unattended publication has been verified. |

## When resuming #64

1. Inspect and update the existing web task prompt to submit research Issues only, preserving its schedule. The task is web-based and not visible in the local Codex automation registry; do not create a duplicate. The GitHub connector still returns 403 for Issue writes, so test whether the web task itself can submit using an authorized route. The workflow limits its own output, not the connected owner's wider GitHub permissions.
2. Browser-check the generated HTML and confirm its filters, links, and snapshot ID. The current manual scan is partial; a complete baseline and linked opportunity/PM-decision lifecycle remain open.
3. Prove an actual scheduled web-task run and fresh project context reading the published knowledge without a supplied path. Keep #64 Partial until these are done. Avoid unnecessary docs-only pushes because both Vercel projects build them.

## 19 November 2026 IN REVIEW checkpoint

- #21: authenticated production manager view and read-only aggregates confirm six eligible completed services still await genuine actuals; all six stored actuals are demo-only. No live service-data writes. The 31 focused backend checks passed. Genuine evidence and live mutation/role checks remain open.
- #29: production demo manager navigated Dashboard, Reports, saved report #2 and Settings within one shell; signed-out access was denied. Restricted-role production checks remain open; the PM confirmed use of the login-page demo manager account.
- #56: refreshed audit exposed eight moderate findings. Compatible Next.js/preset 16.4.6 and transitive lock patches now pass clean install, zero-vulnerability audit, 90 frontend tests, lint (one existing warning), webpack and Turbopack builds, plus independent QA/security review. Publication/deployment evidence must be read separately; keep Verify release pending patched-production checks, restricted-role regression and PM acceptance.
- Preserve unrelated uncommitted staff-chat backend/migration work and pre-existing staged documentation. This patch was prepared in an isolated checkout of f1169c6; no Supabase migration or operational data write was performed.
- Publication blocked: automatic approval review rejected direct main publication pending explicit PM approval of that release target. The patch remains local; no new deployment. Production remains f1169c6. Resume by obtaining main-push approval, verifying the reviewed local commit and remote head, then publishing without unrelated draft/staged changes.
- Publication block resolved by explicit PM approval: pushed and read back GitHub main d2e941b308bb684facb3259df82a1caf7c235f3c. Both production deployments are READY (frontend dpl_G35T5gs925gfeEVoB9LmxXPk6Eox; backend dpl_2FuRGBmXMiqcv2B2ZHJrx2cMvVjF), with aliases attached. All ten HTTP health/auth/manager read checks passed; initial deployment-scoped error/fatal queries were empty. Fresh visual browser checks failed to attach twice; restricted-role tests and PM acceptance remain open. All three cards remain IN REVIEW. Final deployment evidence is recorded locally and in Trello/output report; no extra documentation-only release was made.

## 19 November completion handoff

- #29 and #56 are Done after production manager/supervisor/staff role checks, screenshots and final independent QA/security review. PM explicitly accepted #56. Seven access tests independently repeated; earlier zero audit,90 frontend tests,31 backend checks,lint and both builds remain valid. Production tested is d2e941b; both services READY and corrected30min error/fatal queries empty. See docs/product/IN_REVIEW_COMPLETION_2026-11-19.md.
- #21 PM-requested synthetic expansion is applied: four non-active runs,28 dates,23 initial new actuals derived from weekday averages,Monday closures preserved. Replay checksum unchanged. Live manager/supervisor demo entry/corrections fill the two awaiting dates; all31 actuals remain source=demo,zero genuine actuals,active run18 unchanged. Keep Verify release for the original genuine-service criterion.
- PM-approved QA supervisor/staff accounts4/5 were created via normal registration and deactivated via guarded manager endpoints. Both inactive/session_version2; browser reload denies the prior staff session. No passwords retained in output files. Do not reactivate these accounts as part of routine work.
- Preserve unrelated local chatbot draft/migration and pre-existing staged docs. New work changes only manual seed and verification/status documents. Publication/deployment for this checkpoint is reported separately; no schema migration or genuine service record change occurred.
