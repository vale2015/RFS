# #88 Holiday requests with Management approval: plan

Tracker: [#88](IMPROVEMENT_TRACKER.md). Proposed 2 December 2026 at the PM's request. Status: **Open (READY)**, not started. Suggested tier: **FULL**, because it adds a new table, a new approval action and a chatbot route for every role.

## Goal

- Any employee requests a holiday through a **form** in the app, or through the **chatbot**, which opens the same form.
- **Management is notified** and either **approves** the request or **rejects it with a reason**.
- The employee is notified of the decision.

## Where things stand (checked in code, 2 December 2026)

- There is no holiday, leave or absence feature.
- In-app notifications exist:
  - `notification_service.py` and `notification_route.py` on the backend;
  - the `NotificationBell` component on the frontend;
  - migration `20261030104654_in_app_notifications.sql`.
- The chatbot is Management-only until #85 opens it to every role by permission. The chatbot part of #88 depends on #85.

## Workflow

1. **Request.** The employee opens **Holiday Requests**, from the sidebar or by telling the chatbot "I want to book a holiday".
   - They enter start date, end date, an optional half day at either end, and an optional note.
   - The form shows the working days counted, then the employee submits. Status: **Pending**.
2. **Notify.** Every Management user gets an in-app notification: who, which dates, how many days. The link opens the request.
3. **Decide.** Management approves, or rejects with a **required reason**. Only Pending requests can be decided, and only once.
4. **Inform.** The employee gets an in-app notification of the decision, including the reason for a rejection.
5. **Track.**
   - The employee sees their requests and statuses, and can cancel one while it is still Pending.
   - Management sees all requests, filtered by status and period.
   - The chatbot answers "what is the status of my holiday?" for the user's own requests only.

## Design

- **Allowance.** 25 days per calendar year per employee, earned monthly at 25 ÷ 12 from the start date (`staff_profiles.start_date`), counted in half-day steps over working days. Available days = earned by the holiday's last day − pending − approved, rounded down to a half day. Nothing carries over. Enforced on the server when a request is created and again when it is approved.
- **Shift flag.** Assigned shifts that overlap an approved holiday are returned with `holiday_approved: true` by the shift routes and shown as **Holidays approved**. Shift rows are not changed.
- **Table `holiday_requests`.** Server-only, with RLS on and no client grants, like `staff_shifts`. Columns:
  - `id`, `user_id`, `start_date`, `end_date`, `start_half_day`, `end_half_day`, `days`, `note` (bounded);
  - `status`: `pending`, `approved`, `rejected` or `cancelled`;
  - `decision_reason` (required when rejected), `decided_by`, `decided_at`, `created_at`.
  - Checks: end date not before start date; dates not in the past at creation; no overlap with the user's other pending or approved requests.
- **Permissions.**
  - `request_holiday`: every role, own requests only, with the user id taken from the session.
  - `decide_holiday_requests`: Management only.
  - Both mirrored in `frontend/src/lib/permissions.js`.
- **API.**
  - `POST /api/me/holiday-requests`
  - `GET /api/me/holiday-requests`
  - `POST /api/me/holiday-requests/<id>/cancel`
  - `GET /api/holiday-requests?status=&from=&to=` (Management)
  - `POST /api/holiday-requests/<id>/approve`
  - `POST /api/holiday-requests/<id>/reject`, with a required `reason`
  - Every decision is audited.
- **Chatbot.**
  - A `holiday_request` intent opens the form inside the chat as a structured step, as staff registration does today. The model never fills in or submits the request.
  - A `holiday_status` intent reads the user's own requests.
  - Management gets `holiday_pending`, which lists pending requests and links to approve or reject.
  - No holiday data is sent to the model.
- **Screens.**
  - **Holiday Requests** in the sidebar for every role: form plus "My requests".
  - Management also gets a **To decide** tab, with Approve and Reject buttons. Reject opens a reason box that cannot be empty.

## Packages (sequential, each with its own reviewer)

| Package | Owner and reviewer | Scope |
|---|---|---|
| P1 | Database engineer, database reviewer | `holiday_requests` migration, checks, verify script, replay |
| P2 | Backend engineer, backend reviewer | Permissions, API, overlap and half-day counting, 25-day allowance, Holidays approved shift flag, notifications to Management and to the requester, audit, own-data tests |
| P3 | Frontend engineer, frontend reviewer | Holiday Requests page and form, Management To decide tab, reject reason dialog, bell links |
| P4 | Chatbot engineer, chatbot reviewer | Holiday intents for every role (after #85), form-in-chat, status answers, Management pending list |
| P5 | Coordinator plus reviewer | Merge (the migration goes live on merge), live checks with the three demo logins, backlog handoff |

## Acceptance criteria

1. Every role can submit a holiday request through the form, or start one from the chatbot, for their own account only.
2. Every Management user receives an in-app notification for each new request.
3. Management can approve a request, or reject it only with a non-empty reason. Each request is decided once and the decision is audited.
4. The requester is notified of the decision and sees the reason for a rejection.
5. Overlapping, reversed or past date ranges, and requests over the 25-day yearly allowance, are refused with a clear message. Half days count as 0.5.
5a. Assigned shifts on approved holiday days show **Holidays approved** on Staff Shifts and in the employee's own shifts.
6. Staff and Supervisors cannot see or decide other people's requests. Tests prove this for the API and the chatbot.
7. Backend, frontend and chatbot suites, lint and build pass; the migration replays cleanly; live checks pass with the three demo logins; then PM acceptance.

## PM decisions (2 December 2026)

1. **Allowance: 25 days a year.** The form shows days used, pending and remaining, and the server refuses a request that would go over 25 days.
   - Pending and approved requests count; rejected and cancelled ones do not.
   - Confirmed by the PM (2 December 2026): the holiday year is the calendar year, January to December; unused days are lost at year end, with no carry-over.
   - **Monthly accrual (PM, 2 December 2026).** Each employee earns 25 ÷ 12 ≈ 2.08 days for each month worked, starting from their start date. A full year gives 25 days, and someone starting on 1 July earns about 12.5 days by 31 December.
   - Coordinator rules, for the PM to correct:
     - A month counts once the employee is employed on its first day. The start month counts only if they start on the 1st.
     - A request may use days earned up to the **last day of that holiday**, so August can be booked in March.
     - Available days are rounded down to the nearest half day.
     - Bank holidays are not deducted.
2. **Supervisors only request, like Staff.** Only Management approves or rejects.
3. **Shifts are flagged, not removed.** Assigned shifts on approved holiday days show **Holidays approved** on Staff Shifts and in the employee's shifts, and are left in place for Management to reassign.
   - Payslips keep using shift hours as they are. Holiday pay is not in scope.
4. **Email notifications** go to the backlog as **#89**. #88 uses in-app notifications only.
5. **Half days are allowed.** The first or last day of a request can be a half day, counted as 0.5 against the allowance.

## PM decisions (4 December 2026)

6. **No self-approval.** A Management user cannot approve or reject their own request; a different Management user must decide it. The server refuses self-decisions, and the To decide list leaves out the user's own requests. The live project already has 7 active Management users (read-only check, 4 December), so none needs creating.
7. **Management sees new requests in the dashboard.** Each new request appears as a notification in the Management dashboard's notification bell, opening the request in the To decide tab.
8. **Counted days.** A holiday can be requested and approved on any day of the week. Monday is the restaurant's closing day, so Mondays are not deducted from the allowance; Tuesday to Sunday count, with half days as 0.5. A request that covers only Mondays deducts nothing and is refused with a clear message. This replaces the earlier Monday-to-Friday assumption.
9. **Own shifts view (PM, 4 December 2026).** The app has no page where employees see their own shifts. For #88 the Holidays approved label appears on Staff Shifts only. A weekly Rota / Staff Shifts page for every role, flagging approved holidays, is a new item, [#93](IMPROVEMENT_TRACKER.md).
10. **Third chatbot fix cycle (PM, 4 December 2026).** Approved after P4a failed two reviews. Holiday request and status answers trigger only for the user's own requests (I, my, me) or a bare request; staffing questions that mention a holiday keep their Management routes, because holiday planning is part of the manager's job; questions naming another person never return the sender's own data.
11. **Booking wording (PM, 4 December 2026).** A booking word (book, take, request) with holiday or time-off words opens the form even when shift or paid also appears, for example "can I take time off from my shift on Friday" or "book paid leave".
12. **Maximum people on holiday (PM, 4 December 2026).** Deciding how many people can be on holiday at once is the manager's job, and the final decision stays with them. An approval warning when a Management-set maximum would be exceeded is a separate feature, [#94](IMPROVEMENT_TRACKER.md), not part of #88.
