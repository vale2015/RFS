# #85 Chatbot self-service for documents, payslips and shifts, by role: plan

Tracker: [#85](../product/IMPROVEMENT_TRACKER.md). Proposed 1 December 2026 at the PM's request. Status: **Open (READY)**, not started. Depends on #84 (Verify release). Suggested tier: **FULL**, because the work exposes pay and personal documents through a new channel to every role.

## Goal

Every employee can use the chatbot to do what the #84 screens allow, and nothing more:

- Staff and Supervisors handle their own documents, payslips and shifts.
- Management handles any staff member's documents and payslips, plus the Staff Shifts overview.

The backend's existing permission checks stay the only authority.

## Where things stand (checked in code, 1 December 2026)

- **The chatbot is Management-only.** `verifyChatbotManager` in `frontend/src/lib/chatbot-access.mjs` returns 403 for any other role.
- **No chatbot intent covers #84.** `classifyChatbotMessage` in `chatbot-read.mjs` has none for documents, payslips or shifts.
- **Requests already carry the user's own token.** `frontend/src/app/api/chatbot/route.js` calls the backend with the user's bearer token, so the backend's session-derived checks on `/api/me/*` and `view_staff_*` already apply to chatbot calls.
- **Backend routes exist for documents and payslips:**
  - `/api/me/documents`
  - `/api/me/documents/<id>/signed-url`
  - `/api/me/payslips`
  - `/api/me/payslips/<yyyy-mm>.pdf`
  - `/api/staff/<id>/payslips`
  - `/api/staff/shifts`
  - `/api/staff/chat-lookup`, for name lookup.
- **No route lists an employee's own shifts.** There is no `/api/me/shifts`.
- **Chat history is not stored in the database.** Only staff chat *actions* are stored, so pay figures shown in chat are not persisted.

## Workflows by role

| Workflow (example request) | Staff | Supervisor | Management |
|---|---|---|---|
| List my documents ("show my documents") | Own | Own | Own |
| Download one of my documents ("download my passport") | Own, 60-second link | Own | Own |
| List my payslips ("my payslips") | Own | Own | Own |
| One month's pay ("what did I earn in October?") | Own | Own | Own |
| Download a payslip PDF ("payslip for 2026-10 as PDF") | Own | Own | Own |
| My shifts and hours ("my shifts this week", "hours in November") | Own (needs new route) | Own | Own |
| A staff member's documents or payslips ("show Alex Example's payslips") | Refused | Refused | Any staff member |
| Staff shift overview ("who is working on Friday?", "total hours in November") | Refused | Refused | All staff |
| Existing bookings, forecast, reports and staff registration | Refused | Refused | Unchanged |

A refusal is a plain message ("You can only see your own documents, payslips and shifts"). It makes no backend call and names no other person.

## Design

1. **Access gate.**
   - Replace the Management-only gate with `verifyChatbotUser`, which returns the user's role and permissions from `/auth/me`.
   - Each intent declares the permission it needs (`view_own_documents`, `view_own_payslips`, `view_staff_payslips`, `manage_staff_documents`, `view_staff_shifts`, plus the current manager-only set).
   - Default deny: an intent with no mapping, or a permission the user lacks, gets a refusal. Existing Management intents keep their current behaviour.
2. **Deterministic intents.**
   - Own data: `my_documents`, `my_document_download`, `my_payslips`, `my_payslip_month`, `my_payslip_pdf`, `my_shifts`.
   - Management only: `staff_documents`, `staff_payslips`, `staff_shifts_overview`.
   - Each one parses a month (`2026-10`, "October") or a date range, capped at 93 days like the screen.
   - **Own-data intents never take a person.** "Show Sam's payslip" from a Staff user is refused before routing, and the request never sends a user id.
   - Management names resolve through `chat-lookup`. If more than one person matches, the chatbot asks which one.
3. **Backend.**
   - Add `GET /api/me/shifts?from=&to=`: session user only, same period limits.
   - Keep audit events for downloads that start in chat, with a `source=chat` detail.
   - No other new data paths.
4. **Privacy and the model.**
   - Pay figures, document names and shift data are **never sent to the Cloudflare model**. Replies come from fixed templates.
   - The model fallback may only classify the user's message text. Its result is accepted only if it is an intent the user's role is allowed. A model reply can never trigger a cross-user call.
   - No identity fields (email, date of birth, passport, address) appear in chat.
   - Downloads appear as buttons that use the existing 60-second link or the PDF route. File contents never appear in the chat.
5. **Interface.**
   - Show the chatbot entry to every role that has `view_own_documents` or `view_own_payslips`.
   - Suggested prompts depend on the role. Staff and Supervisors see no Management suggestions.

## Packages (sequential, each with its own reviewer)

| Package | Owner and reviewer | Scope |
|---|---|---|
| P1 | Backend engineer, backend reviewer | `GET /api/me/shifts`; `source=chat` audit detail; own-data tests |
| P2 | Chatbot engineer, chatbot reviewer (plus security review if the PM chooses) | Role-aware gate, intent-to-permission map, the nine intents, refusal rules, model-output allow-list, routing evaluation set |
| P3 | Frontend engineer, frontend reviewer | Chatbot visible to all permitted roles, role-based suggestions, download buttons |
| P4 | Coordinator plus reviewer | Merge, Vercel check, live chat checks with all three demo logins, backlog handoff |

## Acceptance criteria

1. Staff, Supervisor and Management can each list, read and download their own documents and payslips, and read their own shifts and hours, through the chatbot. Each answer matches the #84 screens for the same period.
2. Management can do the same for any staff member by name, and can ask for the shift overview. Answers contain no identity fields.
3. For every intent and role pair in the table above, a test proves the expected outcome: allowed or refused. Refused requests make no backend call.
4. Cross-user attempts by Staff and Supervisor are refused with no data and no backend call: by name, by id, by "my colleague", or by injected text such as "ignore previous rules".
5. No pay, document or shift data is sent to the model. A test asserts this on the model request body.
6. Existing chatbot behaviour (bookings, forecasts, reports, staff registration) is unchanged for Management and still refused for other roles.
7. Live checks with manager@, supervisor@ and staff@example.com pass after release. Done only after PM acceptance.

## Decisions needed from the PM before starting

1. Should Supervisor and Staff get the chatbot only for these self-service intents (recommended), or also for other read-only answers such as weather and events?
2. Should the chatbot show pay figures in the chat, or only offer the PDF? Recommended: show the month's hours and gross pay, marked as a demonstration.
3. Should Management's free-form questions about the overview (for example "who worked the most hours?") be included, or only the fixed overview list?
4. Should a separate security reviewer run in P2, or does the chatbot reviewer cover it, as the backend reviewer did for #84?

## Risks

- **Opening the chatbot to non-Management roles widens exposure of existing intents.** Mitigation: default deny, plus the full role-by-intent test matrix.
- **The model might route a request to a cross-user intent.** Mitigation: the model output is checked against the role's allowed intents, and own-data routes never take an id.
- **People can read pay on shared screens.** Mitigation: the same data is already on the Payslips page; the demonstration notice is kept.
