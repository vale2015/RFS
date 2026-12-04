# #81 Staff registration, staff organisation and Management-only access: implementation plan

30 November 2026. Author: RFS architect (FULL tier, plan only). Status: **proposed plan, not implemented**. The [tracker](../../docs/product/IMPROVEMENT_TRACKER.md) holds status and evidence. The [requirements](../../docs/product/STAFF_AND_BOOKING_WORKFLOW_REQUIREMENTS.md#81-staff-registration-staff-organisation-and-role-based-access) and the PM decisions of 27 and 30 November are binding. This plan extends #54/#69 ([chat workflow](STAFF_MANAGEMENT_CHAT_WORKFLOW.md), [registration UX](STAFF_REGISTRATION_UX_2026-11-20.md)). It changes no code, data or service.

## 1. Gap analysis (evidence from the repository)

| Area | Today | Required | Gap |
|---|---|---|---|
| System access | `users.role` is one of `manager`, `supervisor` or `staff` (`20260811153624`). `permission_service.ROLE_PERMISSIONS` grants `manage_staff_accounts` only to `manager`. | Only Management (Owner, Restaurant Manager, Bar Manager, Head Chef) can create or edit staff and see sensitive data. | Access is chosen separately from the job role ("System access" in #69). A Kitchen job role can hold `manager` access. |
| Job roles | `staff_roles(role_name, department, hourly_rate, standard_shift_hours)`. `staff_cost_service.ROLE_MAP` finds Chef/Kitchen, Waiter/Floor, Bartender/Bar and Supervisor/**Management** by name and department. | 15 roles in a Branch, Area and Role structure. Supervisor sits under Front of house / Restaurant. | No branch, area or access level, and none of the 11 new roles. Renaming rows breaks staff-cost and report costing. |
| Personal fields | `full_name` and `email` only | Name, surname, date of birth, passport number, full address | All missing |
| Employment fields | `staff_role_id` only | Start date, salary type (hourly or fixed; Management is fixed), amount, probation period | All missing |
| Documents | None. No storage client in the backend, which reaches Postgres through SQLAlchemy only. | Passport, right to work (always), tax number document, signed contract and CV, kept privately | No table, bucket, storage credential or upload path |
| Body limits | Flask allows 1 MB for every request (`request_validation.MAX_REQUEST_BODY_BYTES`, #8). The Next proxy buffers the body. Vercel caps function bodies at about 4.5 MB. | Scanned documents | An upload route needs its own bounded limit |
| Chat drafts | `staff_chat_actions.draft` holds at most 2048 bytes, with keys limited to `full_name`, `email`, `application_role` and `staff_role_id`. Drafts expire after 15 minutes, and expired drafts are cleared only on the same actor's next call. | All mandatory fields plus documents, with review and confirmation | Key list, size and expiry are too small. Expired drafts holding personal data could stay indefinitely. |
| Landing | `app/page.jsx` sends `staff` to `/dashboard/profile` and everyone else to `/dashboard`. | All roles land on the same page (PM, 27 and 30 November). | Two different landing pages |
| Audit | `staff_account_audit(action, metadata jsonb)` | Audit of access to and changes of sensitive data | Changes are audited, but nothing records reads or document access |

## 2. Target design

### 2.1 Staff organisation (system access follows the job role)

Add `branch`, `area` (null for Kitchen and Management), `access_level` (`manager`, `supervisor` or `staff`), `costing_key` (nullable), `is_active` and `sort_order` to `staff_roles`, unique on (`branch`, `area`, `role_name`). System access is no longer chosen by hand: `users.role` is set from `staff_roles.access_level` on every create or edit. The existing permission checks, `require_permission` and the chat `_authorize_actor` then keep working unchanged.

| Branch / Area | Roles (access level) |
|---|---|
| Front of house / Bar | Bartender, Bar Commis (staff) |
| Front of house / Restaurant | Supervisor (supervisor), Waiter, Commis (staff) |
| Kitchen | Starters, Pizza, Dessert, Kitchen Porter, Pasta, Mains/Pass (staff) |
| Management | Owner, Restaurant Manager, Bar Manager (replaces the duplicate), Head Chef (manager; salary fixed) |

Keep IDs and hourly rates by updating the legacy rows in place: Waiter, Bartender and Supervisor (moved to Front of house / Restaurant), and Chef renamed to Mains/Pass. Costing switches from (`role_name`, `department`) to `costing_key` (`kitchen_staff` maps to Mains/Pass, `floor_staff` to Waiter, `bar_staff` to Bartender, `supervisor_staff` to Supervisor). `department` stays as a display label for existing consumers. New roles copy the costing rate of the closest existing role. The PM may override these rates, which feed forecasts only and are not personal pay.

### 2.2 Personal and employment data: new table `staff_profiles`

Use a table separate from `users` so that `SAFE_SELECT`, auth and list endpoints can never return sensitive columns by accident. Its columns:

- `user_id` (PK, FK to users, `ON DELETE RESTRICT`)
- Name: `given_name` and `family_name`. `users.full_name` is kept in step by the service.
- `date_of_birth`
- `passport_number`: upper-case, 5–20 letters and digits
- Address: `address_line1`, optional `address_line2`, `city`, `postcode`, `country` (default `GB`)
- `start_date`
- `salary_type` (`hourly` or `fixed`) and `salary_amount` (greater than 0; per hour, or gross per year)
- `probation_months` (0–12)
- `employment_end_date` (nullable, used for retention)
- `created_by`, `updated_by` and timestamps

Every column except the optional address line is NOT NULL, so a new profile is always complete. Existing accounts show **Profile incomplete** until Management completes them. They are not blocked. The service enforces three cross-table rules and a verify script detects any drift:

- Management roles use fixed salary.
- Age at the start date is at least 16. This is an assumption to confirm.
- `users.role` matches `access_level`.

### 2.3 Documents: table `staff_documents` and a private bucket

- **Table columns:** `id uuid`; `user_id` (null while a chat draft is pending); `chat_action_id`; `doc_type` (`passport`, `right_to_work`, `tax_number`, `employment_contract`, `cv`); `state` (`pending`, `stored`, `superseded`, `deleted`); `storage_key` (`documents/<uuid>`, with no name or personal data); `content_type`; `size_bytes`; `sha256`; `original_filename` (sanitised, up to 120 characters, treated as sensitive); `uploaded_by`; `uploaded_at`; `retention_until`; `deleted_at`.
- **Index:** a unique partial index on (`user_id`, `doc_type`) where `state='stored'`. Replacing a document supersedes the old one and never overwrites it.
- **Bucket:** a private Supabase Storage bucket `staff-documents` (`public=false`, `file_size_limit` 4 MB, MIME types `application/pdf`, `image/jpeg` and `image/png`). It has **no** `storage.objects` policies, so only the backend's server-side service credential can reach it. The browser never holds a storage credential.
- **Upload:** one file per request through the existing Next proxy to a Flask route with its own 4 MB limit. That route is exempt from the 1 MB global hook through a narrow allowlist. Before storing a file, the backend checks the declared type, magic bytes and size, and computes SHA-256. It never renders, converts or previews the content; the only decoding is a bounded inflate of PDF object streams so they can be scanned. Validating before anything is stored is preferred to direct signed uploads (a signed-upload variant is the fallback if larger files are needed).
- **Download:** Management only. The backend issues a signed URL that expires after 60 seconds, with `download=` so the file is saved and never shown inline, and audits each issue. Lists show type, date and size, never a URL.
- **Not antivirus-scanned:** no malware scanner is available. The type allowlist, magic-byte check, attachment-only download and no server-side rendering reduce the risk. This residual risk is **open for PM review** (section 2.8); the PM has not accepted it.
- **Fallback if the PM rejects the bucket or service key:** a `bytea` table in Postgres. It is transactional and can be replayed locally, but it grows the database (15 seed staff × 5 documents × up to 4 MB).

### 2.4 Retention proposal (for PM approval; not legal advice)

- **Right-to-work and passport copies:** end of employment plus 2 years. This follows UK Home Office right-to-work guidance.
- **Signed contract and tax document:** end of employment plus 6 years.
- **CV:** end of employment plus 1 year.
- **Profile fields:** kept as long as the longest document rule.

Deactivating an account sets `employment_end_date` and `retention_until`. A scheduled purge job is **out of #81 scope**. It is proposed as a separate tracker item; until it exists, a verify query lists overdue rows.

### 2.5 Permissions and audit

- Add `view_staff_sensitive_data` and `manage_staff_documents` to `ROLE_PERMISSIONS[manager]` only, mirrored in `frontend/src/lib/permissions.js`. Front of house and Kitchen roles, Supervisor included, gain nothing.
- The last-active-manager guard stays. The proposed Owner rule (only an Owner can grant or remove Owner) waits on question Q2.
- An account's own profile page shows only non-sensitive fields.
- Passport numbers are masked to the last 3 characters in lists, reviews, snapshots and receipts. Seeing the full value takes an explicit Management action, and that action is audited.
- New audit actions record **field names only, never values**: `staff_profile_created`, `staff_profile_updated`, `staff_sensitive_viewed`, `staff_document_uploaded`, `staff_document_url_issued`, `staff_document_superseded` and `staff_document_deleted`.
- Logs and errors never include personal values, file contents or signed URLs.

### 2.6 Chat flow (extends the #54/#69 state machine)

- **Intent detection stays deterministic.** The AI model never receives staff fields or documents.
- **Every sensitive value goes through structured fields** in the staff panel, sent through `/api/backend` to Flask, as the password already is. `/api/chatbot` gains a guard: a message that looks like a passport number, date of birth or postcode while a staff draft is active is not forwarded to the model, and the user is pointed to the secure fields. Pattern matching is imperfect, which is a known residual risk.
- **Draft:** the draft takes the new keys; `application_role` is removed because access is derived from the job role. The size limit rises to about 4 KB and expiry to 30 minutes. Expiry sweeps **all** actors on every staff-chat call, so personal data does not stay in abandoned drafts.
- **Documents in the draft:** uploads become `pending` documents linked to `chat_action_id`. They can be retried by document type: a new upload supersedes the pending one.
- **Review:** shows every field, with the passport masked, the four required documents and the contract status. Confirmation uses the existing exact `revision` and idempotent receipt.
- **Confirm:** creates the user, profile and document links in one transaction. A replay returns the stored, masked receipt.
- **Clean-up:** cancel or expiry deletes the pending objects through a compensating step, and the verify script reports orphans.
- **Edit:** the same structure, with masked before/after values. Replacing a document supersedes the old one.

### 2.7 P5 chat sensitive-input guard specification (written by P2, implemented by P5)

**Purpose.** Stop personal values typed into free chat text from reaching the AI model, the staff search echo, logs or the chat transcript. Values belong in the structured staff fields only.

**Where.** In `frontend/src/app/api/chatbot/route.js` `POST`, immediately after the body and `context` are validated and **before** `classifyChatbotMessage`, `taskSignals`, `classifyWithCloudflare`, `chatbotReadTarget` or any backend call. A blocked message never reaches any of them.

**When active.** Always for the passport and National Insurance patterns. The date-of-birth and postcode patterns apply while a staff conversation is active, and (coordinator decision, 1 December 2026) on every message, even before staff management is opened, when the message also contains a personal-detail cue (`born`, `birth`, `birthday`, `DOB`, `postcode`, `post code`, `address`, `lives at`). The chat sets the flag once staff management is opened (a draft, a lookup or the workspace) and keeps it until "New chat", because the composer is hidden during a draft and a flag tied to the draft alone never reached free text. The client signals this with a `context.staff_draft: true` flag, which `validChatbotContext` must accept as a strict boolean. The flag is advisory: the guard protects against accidental disclosure, not a hostile manager, and every value is still validated by the backend.

**Detection** (case-insensitive, on the NFKC-normalised message with invisible characters removed (zero-width, bidirectional, soft hyphen, U+034F, variation selectors) and common Cyrillic and Greek look-alike letters folded to Latin):
- **Passport:** a token of 6–20 letters and digits that contains at least 5 digits, or `TEST\d{4,}` (the seed format), and is either near the words passport, document number or ID, or is the whole message (a bare number as the whole message needs at least 7 digits, so a 6-digit report number alone is allowed). Groups split by spaces, commas, dots, hyphens or underscores are joined first, so `1234 5678 9` and `12-34-56-78-9` match. **Report references (coordinator decision, 1 December 2026):** a number clearly introduced as a report or booking reference (`booking id 123456`, `report 123456`, `report id 123456`, `saved report #123456`) and date-shaped text such as `2026-12-05` are not treated as passport numbers, unless the message also contains the word passport or document number.
- **Date of birth:** `dd/mm/yyyy`, US `mm/dd/yyyy`, `dd-mm-yyyy`, `dd.mm.yyyy`, two-digit years (`01/02/90`), `yyyy-mm-dd`, `yyyy/mm/dd`, `d Month yyyy` or `d Month yy` with spaces, dots, hyphens or slashes (`1-Feb-1990`, `1 Feb 90`, with optional `st`/`of`) or `Month d, yyyy`, dated at least 16 years before today (the backend minimum age at the start date; a report date such as `2012-05-01` still routes normally). A two-digit year up to 10 years after the current year is read as 20yy, so `12/05/27` and `01/02/27` are future dates and never match, while `01/02/90` reads as 1990. Future and current-year booking dates never match, so booking requests in the same chat still work.
- **UK postcode:** `[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}` as a separate token, with any amount of whitespace (including none) between the two halves.
- **National Insurance number:** `[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]`.
- The patterns live in `frontend/src/lib/sensitive-input.mjs` with unit tests.

**Response.** HTTP 200 with `{ text: "For privacy, enter personal details in the secure staff fields below, not in the chat message.", category: "sensitive_input_blocked", workspace: "staff" }`. The reply never echoes the message or the matched value. Nothing is logged except the category, with no pattern name or value. The frontend must not store the blocked message in the conversation history it sends back as `context`, and it should clear the input.

**Tests (P5).** Route tests showing that `classifyWithCloudflare`, `backendRequest` and `console.*` are never called and the reply omits the value for each pattern. Negative cases: `book a table for 4 on 2026-12-05`, `find staff Sam`, `report for 01/11/2026` and `rota for next week` still route normally. Cases with the draft flag off, with and without a personal-detail cue, for the date and postcode patterns. Unicode and zero-width evasion cases.

**Residual risk (open for PM review; not accepted).** Pattern matching is imperfect: free-form addresses, spelled-out dates and unusual passport formats can pass. The UI copy, the structured fields and the rule that the model never receives staff fields remain the main controls.

### 2.8 P2 delivered controls (30 November 2026, local evidence only)

- **Permissions:** `view_staff_sensitive_data` and `manage_staff_documents` are held by the `manager` access level only; they are mirrored in `frontend/src/lib/permissions.js`. `permission_service.JOB_ROLE_CATALOGUE` lists the 15 roles. `access_level_for_job_role` derives access from a job role and fails closed on an unknown or inconsistent row, for example a Kitchen row marked `manager`. `authorize_role_assignment` implements Q2: any Management user can assign any role, including Owner, and non-Management users can assign none. It keeps the last-active-manager guard, comparing the target's access level and status without regard to case and failing closed on an unknown access level, status or manager count. The existing `staff_service` guards are unchanged.
- **Storage client:** `services/document_storage_service.py` reads `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, requires HTTPS (plain HTTP only for localhost), never follows redirects, issues 60-second signed URLs with `download=`, validates the returned URL, and raises errors with fixed messages and no exception context. Keys must match `documents/<uuid>`. It is tested with an injected fake session only.
- **File validation:** `utils/file_validation.py` enforces the type allowlist, extension, magic bytes, markup, ZIP and PDF active-content checks, a 4 MB limit and filename rules. It rejects path, encoding, control, bidirectional-text and reserved-name tricks.
  - **PDF:** rejects JavaScript, launch, submit/import, remote go-to, rich media and XFA names, and file attachments (`/EmbeddedFile(s)`, `/FileAttachment` or an `/EF` entry), including `#xx`-escaped names. A light lexer separates object text from stream data, skipping strings and comments, so the short `/JS` and `/EF` keys are matched only in object text. Every object stream (`/ObjStm`, or a stream dictionary with `/First`) is inflated and scanned within a 16 MB total budget; a file that exceeds the budget, uses any filter other than a single FlateDecode, uses decode parameters or external data, has corrupt compressed data, a missing `endstream`, or an object stream the lexer cannot attribute, is rejected.
  - **JPEG:** the marker segments are walked by their length fields, skipping entropy-coded scan data, and the first real end-of-image marker must end the file (zero padding aside). Data appended after the image is rejected even if it ends with its own end marker.
  - **PNG:** IHDR must be first and IEND last; data after IEND is rejected.
- **Open residual risks for PM review (none accepted by the PM):**
  - No malware scanner (section 2.3).
  - The PDF lexer is not a full parser. A reader that interprets malformed syntax differently from it could see objects it did not scan; known desynchronisation signs fail closed.
  - Payloads inside JPEG comment or APPn segments, PNG ancillary chunks, PDF strings or ordinary (non-object) streams are not rejected unless they match the markup, ZIP or active-content checks. Downloads are attachment-only and nothing is rendered server-side.
  - Allowed PDF features include hyperlinks (`/URI`), additional actions (`/AA`) that do not run JavaScript or launch files, and open actions that only set the view.
  - Camera JPEGs that append extra data after the image (for example an MPF preview or a motion-photo video) are rejected. Staff can re-save or export the photo first.
  - Validation time grows linearly with file size. The lexer checks the gap between a dictionary and a `stream` keyword at most once, so repeated `stream` keywords cannot force a rescan. In local measurements on 4 MB crafted PDFs, the slowest case took about 1.0 second of CPU (repeated empty strings). Repeated `stream` keywords, with the dictionary closed or still open, took about 0.2 seconds. Before this fix, they took minutes. A regression test requires each crafted 4 MB file to finish in under 5 seconds. The upload route is Management-only.
  - The P5 chat guard pattern matching (section 2.7).
- **Masking and audit:** `utils/sensitive_data.py` provides `mask_passport` (`****` plus the last 3 characters) and `mask_profile`, which matches field names without regard to case or `-`/`_`, so `Authorization` is dropped like `authorization`. `services/staff_audit_events.py` validates metadata for the seven events, which may contain only field names, UUIDs and enumerations.
- **Upload limit:** `request_validation.DOCUMENT_UPLOAD_ENDPOINTS = {"staff.upload_staff_document"}`. A multipart POST to that endpoint may be up to 4 MB plus 64 KB and must declare `Content-Length` (otherwise 411). Every other route, method and content type keeps the 1 MB limit. **P3 must name its upload view `upload_staff_document` on `staff_bp`.**

### 2.9 P3 delivered services and APIs (30 November 2026, local and mocked evidence only)

- **Validation:** `staff_profile_validation.py` checks every mandatory field on the server (names, strict YYYY-MM-DD dates, passport, address, postcode, country, start date, salary type and amount, probation 0-12) and the merged-profile rules (Management is fixed salary, age at least 16 at the start date, UK postcode shape, plausible amounts). Messages never echo the value.
- **Transactions:** `staff_profile_service.py` creates, edits and completes accounts so that `users`, `staff_profiles` and the audit rows commit or roll back together. `users.role` is derived from the job role's access level; `application_role` and `full_name` are no longer accepted by `/api/staff/registrations` or `PATCH /api/staff/<id>`. Edits and completion require `expected_updated_at` (the detail's `row_version`); a stale value returns 409 `STALE_STAFF_EDIT`. The P2 `authorize_role_assignment` runs inside the transaction (any Management role may grant any role; last-active-manager guard).
- **Endpoints (all Management only, blueprint and route level):** `POST /<id>/complete-profile`; `POST /<id>/sensitive-view` (named fields only, audited before values are returned); `GET /<id>/documents` (metadata and flags); `POST /<id>/documents` (view `upload_staff_document`; multipart `doc_type`, `file`, optional `supersedes`); `POST /<id>/documents/<document_id>/signed-url` (60 seconds, audited before the URL is returned). A second current document of a type is refused (409) unless `supersedes` names it; the old row becomes `superseded`. A failed database step deletes the just-uploaded object.
- **Flags:** the staff list and detail return `has_profile`, `missing_documents`, `profile_incomplete` (no profile or any of passport, right to work, tax document, CV not stored) and `contract_outstanding` (PM Q1). Detail responses mask the profile with the P2 helpers; `SAFE_SELECT` and the auth query are unchanged.
- **Retention:** deactivation sets `employment_end_date` (not before the start date), profile `retention_until` (end + 6 years) and per-type document retention (2, 2, 6, 6 and 1 years); reactivation clears them. No purge job.
- **Costing:** `find_costing_role` looks up `costing_key` first and falls back to the legacy name and department for one release (remove it once every environment carries the P1 migration). Fixed-salary roles cost `annual_salary / 2,080` per hour (52 weeks x 40 hours, rounded to pence; no on-costs); this convention is an assumption the PM may change. With the PM rates and an 8-hour shift one kitchen, floor, bar and supervisor staff member cost 462.00 per day.
- **Pending until documents are stored (PM Q1 rework, attempt 2):** `POST /api/staff/registrations` creates the account with status `invited` (pending; sign-in and token checks accept only `active`, and `invited -> active` is not an allowed manual status change). `staff_service.activate_when_documents_complete` runs inside the same transaction as each document write (`POST /<id>/documents`) and in complete-profile: when passport, right to work, tax document and CV are all `stored`, it sets `status='active'`, `activated_at=now()`, bumps `session_version`, and audits `staff_activated` (reason only). The upload response gains `account_activated` (boolean). The signed contract may stay outstanding (`contract_outstanding`) and never activates an account. Only accounts with a profile and a `staff_registered` audit row are activated, so link-invited and suspended accounts are untouched. Complete-profile never demotes an already active account (reading of "follows the same rule"; the PM may require pending status for active accounts that lack the four documents, which could lock out current users).
- **Other rework fixes:** `check_profile_consistency` rejects a start date after `employment_end_date` with a 400 `start_date` error (edit merges the stored end date). Complete-profile on an `inactive` account calls `set_retention_on_deactivation`. An empty, blank or null `country` is treated as omitted (GB default on create and completion; unchanged on edit); a non-empty malformed value is still rejected. `GET` staffing rules and `list_operational_roles` return `pay_type`, `annual_salary` and `hourly_rate = NULL` for fixed-salary (Management) roles instead of 0; frontend display of these fields is not changed here.
- **Not done in P3:** the chat service still uses the old `register_staff_in_transaction` and `update_staff_in_transaction` (P5); those accounts are created `active` and are not held pending (P5 must follow PM Q1). Document upload at registration in one request belongs to the P4 form and P5 chat flow. The live database needs the P1 migration before this code is deployed (it reads `costing_key`, `pay_type`, `is_active`, `staff_profiles` and `staff_documents`).

## 3. Packages (sequential; one owner and a separate reviewer each)

Order: **P1 DB → P2 SEC → P3 BE → P4 FE → P5 BOT → P6 DB (contract and seed) → release gates**. Each package runs on local or mocked evidence only. Live actions wait for release gates.

### P1 RFS-DB: expand migration (reviewer: rfs-database-reviewer)
- **Scope:** add the new `staff_roles` columns and the 11 new roles, filling `costing_key` on the legacy rows without renaming them yet. Add `staff_profiles` and `staff_documents` with RLS enabled and access revoked from `anon` and `authenticated`. Widen the `staff_chat_actions` key list, size limit and expiry. Create the bucket in a **separate migration** that runs only when the `storage` schema exists. Changes are additive only, so the current backend keeps working.
- **Files:** `supabase/migrations/<ts>_staff_registration_81.sql`, `<ts>_staff_documents_bucket_81.sql`, `supabase/verify_staff_registration.sql`, `supabase/verify_access.sql`, `schema_snapshot.sql`.
- **Acceptance:**
  - Replays cleanly after existing migrations on local Postgres.
  - The 15 roles have the right access levels.
  - New tables cannot be read by `anon` or `authenticated`.
  - The verify script passes.
  - Rollback notes are included.
- **Tests:** a replay, the verify SQL, and an access check (one Supabase-only step cannot be checked on plain Postgres).
- **Depends on:** #3 (no local Supabase stack). Storage policies cannot be replayed locally, so the bucket SQL is reviewed but verified only at live apply.
- **Risks:** a live drift in `staff_roles` content. Before the contract step, take a read-only inventory of role rows and of the `users.role` and `staff_role_id` counts. No personal values are needed.

### P2 RFS-SEC: defensive controls (reviewer: rfs-security-reviewer)
- **Scope:**
  - New permissions and their frontend mirror.
  - Rules that derive access from the job role and block escalation (Owner rule pending Q2).
  - A storage client module: server-only service credential from the environment, 60-second signed URLs, no logging of URLs.
  - File validation: allowlist, magic bytes, 4 MB limit, filename cleaning.
  - Masking helpers and the per-route upload limit exemption.
  - The audit event schema.
  - The chat-route sensitive-input guard spec, for P5 to implement.
- **Files:** `backend/app/services/permission_service.py`, new `document_storage_service.py`, `file_validation.py`, `utils/request_validation.py`, `backend/app/__init__.py` (exemption only), `frontend/src/lib/permissions.js`, tests.
- **Acceptance:**
  - Only the manager access level holds the new permissions.
  - Forged types, polyglot files, files over 4 MB and path tricks are rejected.
  - No secret or personal value appears in logs.
  - The 1 MB limit still applies to every other route.
- **Tests:** unit tests for the validator and masking, the permission matrix for all 15 roles, and limit regressions from #8.
- **Risks:** mishandling the service key. It belongs in the backend Vercel environment only and needs PM approval.

### P3 RFS-BE: services and APIs (reviewer: rfs-backend-reviewer)
- **Scope:**
  - Validation for every field.
  - Create, edit and complete-profile operations that write `users` and `staff_profiles` in one transaction.
  - Document endpoints: upload, list metadata, issue a signed URL, supersede.
  - A sensitive-view endpoint (Management, audited).
  - Costing lookup switched to `costing_key`, with a fallback by name for one release.
  - Retention fields set on deactivation.
  - Staff list flag for incomplete profiles.
- **Files:** `staff_service.py`, `staff_validation_service.py`, `staff_cost_service.py`, `report_service.py`, `auth_service.py` (no sensitive fields), `api/staff_route.py`, controllers, tests.
- **Acceptance:**
  - Every mandatory field is validated server-side.
  - Supervisor, Front of house and Kitchen get 403 on all staff and document endpoints.
  - Management salary is fixed.
  - Costing results are unchanged before and after the legacy renames.
  - Responses mask passport numbers.
- **Tests:** API contract tests per role, transaction rollback, duplicate email, stale edit, costing regression (staff cost and reports), document upload with a mocked storage client.
- **Depends on:** P1 and P2.
- **Risks:** a cost or report regression; an accidental sensitive field in `SAFE_SELECT`.

### P4 RFS-FE: staff forms, document panel, landing (reviewer: rfs-frontend-reviewer; rfs-ux-reviewer for layout)
- **Scope:**
  - `InviteStaffModal` and `EditStaffModal` carry every field, grouped as Personal, Employment and Documents.
  - The job-role picker is grouped by branch and area. System access is shown read-only, derived from the job role.
  - Salary type is locked to fixed for Management.
  - A reusable `StaffDocumentsPanel` for upload, status and download.
  - Masked passport with an audited reveal. Table flag for incomplete profiles.
  - **Landing:** every role is sent to `/dashboard`. `/dashboard` requires only `view_own_profile` and shows business widgets only with `view_dashboard`. Other roles see a welcome card and a profile link. Backend dashboard APIs keep their current permissions.
- **Files:** `components/staff/*`, a new `components/staff/StaffDocumentsPanel.jsx`, `app/page.jsx`, `lib/dashboard-permissions.js`, `app/dashboard/page.jsx`, tests.
- **Acceptance:**
  - The forms block submission until every mandatory field and required document is present.
  - No sensitive field is visible to non-Management roles.
  - All 15 roles land on `/dashboard` without a 403 loop.
  - Keyboard and 320 px layouts work.
- **Tests:** component tests per field and role; landing tests for the manager, supervisor and staff access levels.
- **Depends on:** P3.

### P5 RFS-BOT: chat registration and edit (reviewer: rfs-ai-chatbot-reviewer)
- **Scope:**
  - `staff_chat_service.py` handles the new draft keys, documents in the draft, masked review, the confirm transaction, the sweep across all actors and compensating clean-up.
  - `StaffConversation.jsx` collects every field in structured steps and reuses `StaffDocumentsPanel`.
  - The `/api/chatbot` sensitive-input guard.
  - Updates to the chat workflow docs.
- **Acceptance:**
  - A Management user can register a complete staff member entirely in chat: review, then explicit Confirm.
  - A double confirm or a network retry creates one account with one set of documents.
  - Cancel or expiry leaves no pending objects.
  - The model receives no field values, documents or URLs.
  - Non-Management users are refused.
- **Tests:** service tests (state machine, replay, expiry sweep, orphans); component tests; route tests showing sensitive messages are not forwarded; a chatbot evaluation of intent routing; the #54/#69 regressions.
- **Depends on:** P3 and P4.
- **Risks:** personal data typed into free text (mitigated by the guard and the UI copy); long sessions running past expiry.

### P6 RFS-DB: contract migration and local seed (reviewer: rfs-database-reviewer)
- **Scope:**
  - The contract migration: rename legacy roles in place, map existing accounts to job roles per Q4, and enforce access-level consistency.
  - `supabase/seed/staff_81_fictitious.sql` plus a local loader script with 15 fictitious employees, one per role:
    - Emails on the reserved `example.invalid` domain.
    - Passport numbers clearly fake (`TEST0000NN`) and fictional addresses.
    - One generated PDF per required document, each marked "FICTITIOUS SAMPLE".
    - An unusable password hash and status `inactive` by default. A local-only password, read from the environment, can be used to test roles.
- **Acceptance:**
  - The seed is idempotent locally.
  - All 15 profiles are complete.
  - No real identity data is used.
  - Costing results match the P3 baseline.
- **Depends on:** P3 (backend tolerant of both role labels) and Q4.

### Release gates (coordinator; each needs specific PM approval)
1. Create the private bucket and add the backend service credential and Supabase URL to the backend Vercel environment only.
2. Apply the P1 migrations live, deploy P2–P5 (merge to `main` under the standing approval), then apply P6 live.
3. Seed the 15 fictitious employees live, which needs a specific approval beyond the 27 November consent to create records.
4. PM signs in and checks each of the 4 Management roles and one non-Management role.

Record Git, Supabase, Vercel and PM-acceptance states separately in the tracker.

## 4. Key risks
- **Personal data reaching the model or logs:** structured fields, the route guard and redaction tests.
- **Costing regression from role renames:** expand/contract with `costing_key` and a before/after regression test.
- **Privilege escalation through Management-granted roles:** Q2 and the last-manager guard.
- **Unscanned uploads:** strict validation and attachment-only download; the remaining residual risks are open for PM review (section 2.8).
- **#3 blocks local Storage replay:** bucket SQL is verified at live apply.
- **Retention without a purge job:** a verify query until a follow-up item is delivered.

## 5. PM questions (essential only)
1. **Q1 Contract timing:** can an account be created before the signed contract is uploaded, flagged "Contract outstanding"? Recommended: yes; the other four documents are required at submit.
2. **Q2 Owner control:** can any Management role grant or remove Owner and the other Management roles? Recommended: only an Owner grants or removes Owner.
3. **Q3 Retention:** approve the periods in section 2.4, or refer them for legal or HR confirmation.
4. **Q4 Existing accounts:** which Management job role does each existing `manager` account get? Recommended: the PM's account becomes Owner and any other manager becomes Restaurant Manager.

Assumptions the PM may override without blocking:
- Salary amount is per hour for hourly pay or gross per year for fixed pay.
- Probation period is 0–12 months.
- Minimum age is 16.
- Files are PDF, JPEG or PNG, up to 4 MB each.
- Costing rates for the new roles copy the closest existing role.

### PM answers to plan questions (30 November 2026)

- **Q1 Contract timing:** yes. An account can be created before the signed contract is uploaded; it is flagged "Contract outstanding". Passport, right to work, tax document and CV are required at registration.
- **Q2 Owner control:** any Management role (Owner, Restaurant Manager, Bar Manager, Head Chef) can grant or remove any role, including Owner. The last-active-manager guard stays.
- **Q3 Retention:** approved as proposed in section 2.4 (passport and right to work 2 years, contract and tax document 6 years, CV 1 year after employment ends).
- **Q4 Existing accounts:** every existing `manager` account, including the PM's, becomes Restaurant Manager.
- **Landing page:** everyone lands on the same page; the features available there depend on the role.
- **Pay rates (PM, 30 November 2026):** every role, including the four legacy roles, gets a new made-up but consistent rate instead of copying legacy rates. Hourly: Bar Commis £12.75, Bartender £13.50, Commis £12.75, Waiter £13.25, Supervisor £15.00, Kitchen Porter £12.75, Starters £14.00, Pizza £14.00, Pasta £14.50, Dessert £14.50, Mains/Pass £16.00. Fixed annual (Management): Bar Manager £36,000, Restaurant Manager £42,000, Head Chef £45,000, Owner £60,000. P1 stores the rates; P3 converts fixed salaries to an hourly cost for staffing forecasts and updates the staff-cost regression test, which will show changed figures.

### P4 frontend rework (attempt 2, 30 November 2026)

- Edit dialog: when the staff detail has `has_profile` false the form requires every mandatory field and the job role and saves through `POST /api/staff/<id>/complete-profile` with `expected_updated_at`. Only error code `STALE_STAFF_EDIT` offers "Reload latest details"; any other 409 shows its message and keeps the form.
- All staff dialogs share `useModalDialog`: Escape closes (ignored while a request runs), Tab stays inside, focus returns to the opening control.
- Documents panel wraps and stacks at 320px. Registration tests use direct change events (about 0.7 s each instead of 3.5 s). Pixel-level 320px rendering is not browser-verified.

### 2.12 P5 upload outside the manager lock (1 December 2026, local and mocked evidence only)

`store_action_document` no longer uploads (up to 4 MB) while `pg_advisory_xact_lock(54054,1)` or a row lock is held. An unlocked pre-check (plain role/status read, unlocked action read, expiry check) rejects an unsupported type, a non-manager, a missing, other-actor or expired action before any object is written. The object is then uploaded, and the short locked transaction re-authorizes, re-reads the action and writes the rows. If that transaction fails (authority lost, action expired meanwhile, database error), it rolls back first, then deletes the object and re-raises the original error. Replacement, revision bump, return value, audit and `purge_orphaned_documents` are unchanged. Tests assert storage calls never run under the lock and that rejected calls take no lock and write no object.

### 2.11 P5 rework (1 December 2026, attempt 2, local and mocked evidence only)

The guard now treats the staff flag as sticky for the conversation, normalises input (NFKC, invisible characters, look-alike letters), joins spaced numbers, accepts the report-reference exception and US/two-digit dates (section 2.7). The staff lookup box applies the same guard. `staff_service.invite_staff` no longer takes `application_role`: a new invitation is created through `staff_profile_service.create_in_transaction` (access derived from the job role, profile written in the same transaction) with an unusable random password; re-issuing an invitation is unchanged.

### 2.10 P5 delivered chat registration and edit (1 December 2026, local and mocked evidence only)

See the P5 update in [the chat workflow](STAFF_MANAGEMENT_CHAT_WORKFLOW.md). `staff_chat_service.py` now creates and edits through `staff_profile_service.create_in_transaction` and `update_in_transaction`; the old `register_staff*` and `update_staff*` paths in `staff_service.py` are removed. Pending documents use `POST /api/staff/chat-actions/<id>/documents` (allowlisted for the 4 MB limit). The 2.7 guard is `frontend/src/lib/sensitive-input.mjs`, applied in `/api/chatbot`. Not verified: the Postgres integration test (needs a disposable database), live bucket, live model and Vercel. Known limits: an account without a profile cannot be completed in chat; legacy drafts holding `full_name` or `application_role` fail review after deployment; the guard is pattern-based.
