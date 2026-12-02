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
| P2 | Backend engineer, backend reviewer | Permissions, API, overlap and day counting, notifications to Management and to the requester, audit, own-data tests |
| P3 | Frontend engineer, frontend reviewer | Holiday Requests page and form, Management To decide tab, reject reason dialog, bell links |
| P4 | Chatbot engineer, chatbot reviewer | Holiday intents for every role (after #85), form-in-chat, status answers, Management pending list |
| P5 | Coordinator plus reviewer | Merge (the migration goes live on merge), live checks with the three demo logins, backlog handoff |

## Acceptance criteria

1. Every role can submit a holiday request through the form, or start one from the chatbot, for their own account only.
2. Every Management user receives an in-app notification for each new request.
3. Management can approve a request, or reject it only with a non-empty reason. Each request is decided once and the decision is audited.
4. The requester is notified of the decision and sees the reason for a rejection.
5. Overlapping, reversed or past date ranges are refused with a clear message.
6. Staff and Supervisors cannot see or decide other people's requests. Tests prove this for the API and the chatbot.
7. Backend, frontend and chatbot suites, lint and build pass; the migration replays cleanly; live checks pass with the three demo logins; then PM acceptance.

## Decisions needed from the PM before starting

1. **Allowance:** should requests be checked against a yearly holiday allowance (for example 28 days in the UK, pro rata), or recorded without a limit for now?
2. **Supervisors:** do they request like Staff only, or also approve their team's requests?
3. **Shifts:** should an approved holiday remove or flag the person's assigned shifts on those days, or stay separate for now?
4. **Email:** are in-app notifications enough, or should Management also get an email?
5. **Half days:** should they be supported?
