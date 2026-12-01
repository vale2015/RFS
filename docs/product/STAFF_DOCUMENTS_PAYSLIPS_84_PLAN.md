# #84 Personal Documents and Payslips: implementation plan

Tracker: [#84](IMPROVEMENT_TRACKER.md). Depends on #81 (Done). Triage: **FULL**. Personal data and pay are visible to every role, so server-side own-data-only access is the main risk.

## PM decisions (1 December 2026)

1. Worked hours come from **assigned shifts**. Demonstration shift data may be generated.
2. Payslips may be sample documents, even near-empty, titled **Payslip**. Gross pay only:
   - hourly roles: hours from shifts × the role's hourly rate;
   - salaried roles: annual salary ÷ 12.
   No PAYE, National Insurance or pension deductions. Every payslip is marked as a demonstration.
3. Two sections, **Personal Documents** and **Payslips**, for every role:
   - staff see only their own documents and payslips;
   - Management can see any staff member's.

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
- **Screens:** sidebar entries **Personal Documents** and **Payslips** for every role.
  - Management sees a staff picker; other roles see their own data only.
  - Downloads use the existing 60-second attachment flow.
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
