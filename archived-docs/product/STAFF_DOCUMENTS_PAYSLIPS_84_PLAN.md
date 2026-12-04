# #84 Personal Documents and Payslips: implementation plan

Tracker: [#84](../../docs/product/IMPROVEMENT_TRACKER.md). Depends on #81 (Done). Triage: **FULL**. Personal data and pay are visible to every role, so server-side own-data-only access is the main risk.

## PM decisions (1 December 2026)

1. Worked hours come from **assigned shifts**. Demonstration shift data may be generated.
2. Payslips may be sample documents, even near-empty, titled **Payslip**. Gross pay only:
   - hourly roles: hours from shifts × the role's hourly rate;
   - salaried roles: annual salary ÷ 12.
   No PAYE, National Insurance or pension deductions. Every payslip is marked as a demonstration.
3. Two sections, **Personal Documents** and **Payslips**, for every role:
   - staff see only their own documents and payslips;
   - Management can see any staff member's.

4. **Added 1 December 2026:** a third section, **visible only to Management**, lists every staff member with all their assigned shifts and their hourly wage. Salaried roles show the annual salary and its hourly equivalent (salary ÷ 2,080).

## Gap

- There is no shift-assignment data. Only `staff_roles.standard_shift_hours` exists.
- Documents are reachable only from the Management staff screen.
- There is no payslip model.
- Supervisor and Staff have only `view_own_profile`.

## Design

- **Table `staff_shifts`:** `id`, `user_id` (FK users), `shift_date`, `start_time`, `end_time`, `hours` (generated or checked, greater than 0 and at most 16), `staff_role_id`, `created_at`, plus `UNIQUE (user_id, shift_date, start_time)`.
  - Server-only: RLS on, no policy, revoked from anon and authenticated, like the other #81 tables.
  - Payslips are **not stored**. They are computed from shifts per calendar month and rendered as a simple PDF on request, marked "Demonstration payslip, not a legal document". That way no new personal file needs storing.
- **Permissions:** add `view_own_documents` and `view_own_payslips` to all three roles. Management keeps `manage_staff_documents` and gains `view_staff_payslips`. Mirror both in `frontend/src/lib/permissions.js`.
- **API:**
  - `GET /api/me/documents`
  - `POST /api/me/documents/<id>/signed-url`, which only issues a link for the caller's own `stored` documents and is audited
  - `GET /api/me/payslips`, listing months with hours and gross pay
  - `GET /api/me/payslips/<yyyy-mm>.pdf`
  - Management equivalents: `/api/staff/<id>/payslips` and `/api/staff/<id>/payslips/<yyyy-mm>.pdf`
  - The user id always comes from the session, never from the request for `/me` routes.
  - Management-only overview: `GET /api/staff/shifts?from=&to=` returns every staff member with their job role, hourly wage (or salary and hourly equivalent) and their shifts in the period. It uses a new `view_staff_shifts` permission held only by Management and returns no personal identity fields.
- **Screens:** sidebar entries **Personal Documents** and **Payslips** for every role.
  - Management sees a staff picker; other roles see their own data only.
  - Downloads use the existing 60-second attachment flow.
  - A Management-only sidebar entry, **Staff Shifts**, shows all staff with their shifts and hourly wage, a period selector and hour totals. Other roles neither see the entry nor can reach the page or its endpoint.
- **Demo data:** generate about 3 months of assigned shifts for the 15 sample staff and the demo Supervisor and Staff accounts. Use a loader through the API, or a reviewed SQL insert limited to example.com and example.invalid accounts, so the payslips have figures.

## Packages (sequential, each with a separate reviewer)

| Package | Owner and reviewer | Scope |
|---|---|---|
| P1 | Database engineer, database reviewer | `staff_shifts` migration, verify script, replay |
| P2 | Backend engineer, backend reviewer (plus security review) | Permissions, `/me` and Management endpoints, payslip calculation and PDF, own-data tests |
| P3 | Frontend engineer, frontend reviewer | Two sections, staff picker for Management, sidebar, tests |
| P4 | Coordinator plus reviewer | Live demo shifts for sample and demo accounts; live checks with each demo login |

## Release gate

The P1 migration goes live automatically when it is merged to `main` (Supabase GitHub integration). It is additive: a new empty table. Under the 1 December PM direction to build #84 with made-up demonstration shift data, the coordinator merges after the reviews pass. Demo shifts are written only for example.com and example.invalid accounts.

## Risks

- A wrong check on `/me` routes could expose another person's documents or pay. Mitigation: session-derived ids only, plus tests that try other users' ids.
- Gross-only demonstration payslips could be mistaken for real ones. Mitigation: a watermark and title on every payslip.
- Making signed links available to non-managers widens access to the private bucket. Mitigation: links only for the caller's own stored rows, 60-second expiry, audited.

## P1 review notes (1 December 2026, database review passed, nothing blocking)

Fold these into P2, or into a small P1 follow-up before the merge to main, since merging applies the migration live:
- Add `SET LOCAL lock_timeout = '5s'` to the migration, as in the #81 contract migration.
- Make `verify_staff_shifts.sql` check constraints by name. If `staff_shifts_no_overnight_84` were dropped, the hours checks would still reject overnight shifts and hide the loss.
- In P2, use whole minutes or `ROUND_HALF_UP` for hours. Shift times with seconds can land on an exact half (18 s = 0.005 h), and Python's default rounding then gives a value the database rejects.
- In P2, never write an end time of `24:00`. psycopg2 reads it back as midnight.
- Overlapping shifts on the same day are allowed if they start at different times. This is a product decision; keep it unless the PM objects.

## P2 review notes (1 December 2026, backend review passed, nothing blocking)

- PM decision: the backend reviewer also covers the own-data security checks; no separate security reviewer.
- Result: 7 criteria met; focused 288 passed; full backend suite 1037 passed, 8 skipped; 14 reviewer own-data probes passed (session-only ids, forged role 403, crafted months 400/404, overview keys limited to id, name, role, branch, pay and shifts).
- Before P4: `hours_between` in `staff_payroll_service.py` drops seconds. P4 demo shifts must use whole-minute times (or the function must reject seconds).
- PM to confirm: salaried staff get a payslip only in months that have shifts.
- Payslip SQL was tested only against the in-memory fake; P4 live checks cover Postgres. Non-Latin names may render as boxes in the PDF.
- PM decision (1 December 2026): keep payslips only for months with shifts, including for salaried staff.

## P3 review notes (1 December 2026, frontend review passed after one rework cycle)

- Attempt 1 found two defects: duplicate Download buttons for superseded documents in the Management view, and Staff Shifts period errors that highlighted no field. A smaller finding: the previous person's data stayed visible after a person switch. All three were fixed in attempt 2.
- Result: test:components 151/151, test:unit 61/61, lint 0 errors, `npm run build` passed.
- Open: no browser, responsive or keyboard check yet (P4 live checks). Superseded rows are filtered in the browser only. A download started before a person switch can still finish.

## P4 release (1 December 2026)

- PM chose to merge without the two P1 hardening tweaks (lock_timeout, verify-by-name); they remain a small follow-up.
- Git `main` 572762b (merge of P1-P3). GitHub Backend tests, Migration replay, Staff-chat PostgreSQL 17 and Supabase Preview passed. Vercel `rfs` and `rfs-backend` production READY.
- Supabase: migration 20261202120000 applied by the GitHub integration; `staff_shifts` has RLS on and no anon or authenticated privileges.
- PM-approved demo data: made-up pay profiles for supervisor@example.com (Supervisor, £15.00/h) and staff@example.com (Bartender, £13.50/h) added through the live Management complete-profile API. `supabase/seed/staff_shifts_84_demo.sql` passed database review (local replay, negative domains, idempotent) and was run once live: 1,105 shifts, 17 users, 0 outside example.com/example.invalid, 1 Sep to 30 Nov 2026.
- Live API checks with the three demo logins: own documents and payslips 200; Supervisor and Staff payslip figures correct, PDFs watermarked; Supervisor and Staff get 403 on Staff Shifts and other people's payslips and documents; the Manager overview has 21 rows with no identity fields.
- Open: PM sign-in check of the three screens in a browser (no visual, responsive or keyboard check was run) and PM acceptance.
