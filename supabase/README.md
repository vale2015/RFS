# Database migrations

**Current status (2026-10-30):** the repository has 12 timestamped migrations. The notification migration was applied to the live project and its RLS/grants were checked, as recorded under [tracker #57](../docs/product/IMPROVEMENT_TRACKER.md). The dated paragraphs below preserve the migration/release chronology; statements such as “pending” or “not updated” describe that earlier point in time, not today's state. Always check the tracker and run a fresh migration list/dry-run before another release.

`migrations/` is the ordered, forward-only schema history for the application.
It reconstructs the seven original tables, the two staff-account changes, the
demand-date primary key, server-only access control for bookings, shared
authentication rate-limit counters, and server-only access for all application
tables and sequences.
The older `backend/migrations/001_staff_accounts.sql` is a combined manual
script kept for historical reference; do **not** run it in addition to these
timestamped migrations. Its rollback is also manual and is not part of the
forward migration chain.

## Fresh local database

Install the Supabase CLI and Docker, then initialize/link the project using
the [Supabase CLI guide](https://supabase.com/docs/guides/local-development/cli-workflows).
From the repository root, run `supabase db reset` to create the application
schema from scratch. Check `supabase migration list` and run the read-only
verification query below. No production records, users, or passwords are
included in these schema migrations.

## Existing RFS Supabase project

The live project's original tables were created before migration tracking.
On 2026-10-22, the missing baseline version `20260811000000` was recorded in
`supabase_migrations.schema_migrations` after the application-table schema
fingerprint matched a fresh replay of all six migration files. No baseline SQL
was rerun on the live database. The baseline reconciliation confirmed all six
versions at that point. A seventh access-control migration was applied to the
live project on 2026-10-22, and its history now records seven ordered versions.
Before any future push, confirm the local and remote versions match with
`supabase migration list` and inspect `supabase db push --dry-run`.

### Baseline reconciliation evidence (2026-10-22)

A disposable PGlite/PostgreSQL 17.5 runtime replayed the six SQL files from an
empty database; a separate PostgreSQL 18 replay also passed. The PostgreSQL 17
replay produced all ten application tables with RLS enabled. The
read-only [schema snapshot](schema_snapshot.sql) produced the same normalized
fingerprint on the replay database and the live PostgreSQL 17 project:
`04d4ff8e7f049068d9f4acb0b4312c5f`. This covers application-table
columns, defaults, constraints, indexes, RLS, policies, and triggers; it
excludes role grants and unrelated Supabase-managed objects. A separate live
privilege check confirmed that `bookings` and `auth_rate_limits` have no
`anon`/`authenticated` SELECT privilege. The other eight tables still had
client grants at that time; the seventh migration removed them under item 4.

The migration-history insert was conditional on that live fingerprint, all ten
application tables, all five later migration versions, and absence of the
baseline row. A subsequent read confirmed all six ordered versions. The
GitHub [migration replay workflow](../.github/workflows/migration-replay.yml)
was introduced in `4365f46`. Its first
[run](https://github.com/vale2015/RFS/actions/runs/39799268212)
never started a runner because of a GitHub account billing lock. On 2026-10-22,
the CLI migration list matched all seven applied
versions and `db push --dry-run --skip-vault --project-ref szvihzuaybmqkxwkoyli`
reported only `20261022161025_report_history.sql` pending, without applying it.
The local Supabase CLI/Docker stack remains unavailable here. Do not mistake
the embedded PostgreSQL check or GitHub's PostgreSQL-container replay for a
full Supabase-stack reset. Before future migrations, run both the replay and
dry-run gates again against the proposed change.

A rerun of [workflow 39803299668](https://github.com/vale2015/RFS/actions/runs/39803299668)
on 2026-10-22 again failed before a runner started; GitHub still reported an
account billing lock. The CLI dry-run passed, but the workflow gate did not.

On 2026-10-23, [main replay 39816288254](https://github.com/vale2015/RFS/actions/runs/39816288254)
passed on its third attempt. The report-history branch's
[replay 39930072476](https://github.com/vale2015/RFS/actions/runs/39930072476)
passed with the eighth migration and expanded privilege checks. A repeat CLI
list and dry-run showed seven matching applied versions and only that migration
pending. A later read-only live check found version `20261022161025` recorded
and `public.report_history` present; this work session did not run `db push`.
Live checks confirmed RLS enabled, no client policies, no effective
`anon`/`authenticated` table DML or sequence usage, and retained `postgres`
table access. The official local Supabase-stack reset is still outstanding.

On 2026-10-23, a CLI `db push --dry-run --skip-vault --project-ref
szvihzuaybmqkxwkoyli` reported only `20261023104500_immutable_forecast_runs.sql`
pending. [GitHub replay 39935073350](https://github.com/vale2015/RFS/actions/runs/39935073350)
then passed, and the CLI applied that migration to the live project. Read-only
checks confirmed three new RLS tables and immutability triggers, no client
table/sequence/function privileges, server access, and all 212 legacy staffing
rows intact. No new run was created. The production application code has not
been updated; item 20 remains Partial until the manager-facing release flow is
verified.

For an official full-stack verification when Docker and the CLI are available:
run **local** `supabase db reset` (never `--linked`), compare the resulting
schema, inspect `supabase migration list`, and run `supabase db push --dry-run`.
Never run `db reset --linked` against the live project.

For future changes, generate a new migration with `supabase migration new`,
test on a disposable/local database with `supabase db reset`, review the
advisors, then deploy the migration. Do not edit a migration already applied
to a shared database.

### In-app notifications rollout (applied; release verification remains)

`20261030104654_in_app_notifications.sql` added a private, RLS-enabled,
server-only inbox table with explicit client-role revocations. At the initial
review, a CLI dry-run listed it as pending; it was subsequently applied to the
live project, with RLS and grants checked as recorded in [tracker #57](../docs/product/IMPROVEMENT_TRACKER.md).
The Flask report-save path writes a notification in the same transaction as the
saved report. A real end-to-end recipient-scoping/read-state check is still
outstanding, so the UI redesign remains Partial. A fresh local full-stack
replay is still a separate migration-verification gate; do not infer it from
the live applied status.

```sql
-- Historical baseline read-only checks: expect the 10 named baseline tables,
-- one demand-date primary key, and RLS on those named tables. Newer migrations
-- add more application tables; this is not a total live-table count.
SELECT count(*) AS application_tables
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
  AND c.relname IN (
    'users', 'bookings', 'restaurant_demand_features', 'staff_roles',
    'staffing_rules', 'staff_cost_forecast', 'business_settings',
    'user_account_tokens', 'staff_account_audit', 'auth_rate_limits'
  );

SELECT pg_get_constraintdef(oid) AS demand_date_constraint
FROM pg_constraint
WHERE conrelid = 'public.restaurant_demand_features'::regclass
  AND conname = 'restaurant_demand_features_pkey';

SELECT c.relname, c.relrowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r'
ORDER BY c.relname;

-- Expect false for both client roles, true for the server role.
SELECT
  has_table_privilege('anon', 'public.bookings', 'SELECT') AS anon_can_read,
  has_table_privilege('authenticated', 'public.bookings', 'SELECT') AS authenticated_can_read,
  has_table_privilege('postgres', 'public.bookings', 'SELECT') AS server_can_read,
  has_sequence_privilege('anon', 'public.bookings_id_seq', 'USAGE') AS anon_sequence_usage;

-- Authentication counters are also server-only.
SELECT
  has_table_privilege('anon', 'public.auth_rate_limits', 'SELECT') AS anon_can_read,
  has_table_privilege('authenticated', 'public.auth_rate_limits', 'SELECT') AS authenticated_can_read,
  has_table_privilege('postgres', 'public.auth_rate_limits', 'SELECT') AS server_can_read;
```

The historical baseline mirrors the earlier database state. The earlier
`secure_bookings_server_only_access` migration enables RLS and revokes direct
`anon`/`authenticated` table and sequence privileges while retaining the
server-side `postgres` role's access. No Data API policies are needed because
the browser accesses bookings only through Flask.
The live database also has an unused `set_guest_minutes()` function with no
trigger; it is not part of the app schema or migration chain. The seventh
migration revokes its client execution privilege if it exists.

## Application access verification (2026-10-22)

The seventh migration, `restrict_public_application_access`, was applied to
the live Supabase project. It removes `anon` and `authenticated` privileges
from all ten application tables and eight sequences. No browser access to
these objects through the Data API is intended; Flask uses the direct
server-side `postgres` connection. It also removes client grants from future
objects created by the `postgres` role. The read-only
[`verify_access.sql`](verify_access.sql) check passed on live Supabase and a
disposable PostgreSQL 17.5 replay. Live `SET LOCAL ROLE` checks confirmed that
both client roles receive permission denied (`42501`) when selecting an
application table; `postgres` and `service_role` retained access.

The platform-managed `supabase_admin` role still has default grants that can
expose **new** public objects to client roles. The connected `postgres` role
cannot change those defaults. Before treating item 4 as complete, verify and
disable the project's “Automatically expose new tables/functions” Data API
setting in Supabase, or otherwise remove those platform grants, then create a
disposable object to verify it has no client privileges. This is distinct from
the already-restricted existing application objects. The GitHub replay job
passed on 2026-10-23; that does not resolve the platform-managed future-object
default-grant issue.

`auth_rate_limit_counters` creates a server-only table for hashed login-email,
login-IP, and public token-endpoint counters. It has no browser/Data API policy.
The backend prunes counters older than two days opportunistically.

## #81 staff registration expand migrations (P1, repository only)

`20261130120000_staff_registration_81.sql` adds `staff_roles` organisation
columns and the 11 new roles (15 in total; legacy rows keep id, name,
department; they gain branch/area/access level, `costing_key` and the PM pay
rate; all 15 roles carry `pay_type` hourly or fixed, with `annual_salary` for
the four fixed Management roles and `hourly_rate` 0),
deleting a chat action or its user keeps pending document metadata with
`chat_action_id` NULL (no failing check; the orphan report lists it); it also
widens `staff_chat_actions` drafts (4096 bytes, 30 minute default expiry, new
keys; `application_role` stays allowed until P5/P6) and creates the server-only
`staff_profiles` and `staff_documents` tables (RLS on, no client grants).
`20261130120100_staff_documents_bucket_81.sql` creates the private
`staff-documents` bucket only if `storage.buckets` exists, with no
`storage.objects` policies. It is verifiable only at live apply (tracker #3).
Neither migration has been applied to the live project; that needs specific PM
approval. Before applying, take a read-only inventory of `staff_roles` (the
migration aborts if the four legacy rows are not exactly one each).

Replay: apply the migrations in order; on an empty database insert synthetic
Chef/Kitchen, Waiter/Floor, Bartender/Bar and Supervisor/Management rows into
`staff_roles` before `20261130120000`, then run
[`verify_staff_registration.sql`](verify_staff_registration.sql) (it also
reports overdue retention, orphan pending documents and accounts without a
profile). The migration-replay workflow inserts those four synthetic rows
before `20261130120000` and runs the script. Rollback
SQL is in the header comments of both migrations; dropping the two new tables
deletes their data.

## #84 staff shifts migration (P1, repository only)

`20261202120000_staff_shifts_84.sql` adds the server-only `staff_shifts` table (assigned
shifts used to compute demonstration payslips; payslips are not stored): `user_id` and
`staff_role_id` RESTRICT, `created_by` SET NULL, `UNIQUE (user_id, shift_date, start_time)`,
an index on `(user_id, shift_date)`, and CHECKs keeping `hours` within (0, 16] and equal
to `end_time - start_time` rounded to 2 decimals. Overnight shifts are rejected
(`end_time > start_time`); a shift across midnight is entered as two rows. RLS is on with
no policy and no client grants. Purely additive; rollback is `DROP TABLE public.staff_shifts`
(destroys its rows). It is not applied to the live project, and merging it to `main`
auto-applies it, so that needs the coordinator's approval. Verify with
[`verify_staff_shifts.sql`](verify_staff_shifts.sql) (run by the migration-replay workflow).

## #81 staff registration contract migration and local seed (P6, repository only)

`20261201120000_staff_registration_81_contract.sql` is the contract step. It
renames the legacy `Chef` role in place to `Mains/Pass` (id, `costing_key`,
department, rate and shift hours are kept, so staff-cost and report figures do
not change; only the role label does, and immutable historical forecast
snapshots keep `Chef`). Per PM Q4 every `manager` account whose job role is not
already a Management role becomes Restaurant Manager; a `supervisor` account
with no job role becomes Supervisor; a `staff` account with no job role stays
without one (nothing identifies it, so Management assigns it; the verify script
reports the count). Each remapped account gets a `staff_account_audit` row
(`staff_role_contract_81`, previous and new `staff_role_id` only).

It then makes `staff_roles.branch` and `access_level` NOT NULL, allows manager
access only in the Management branch, and adds the composite foreign key
`users (staff_role_id, role) -> staff_roles (id, access_level)`, so system
access can never disagree with the job role (PostgreSQL 15+ for
`ON DELETE SET NULL (staff_role_id)`; live runs 17). The whole migration is one
transaction and aborts with nothing applied when `staff_roles` is not the 15
P1 rows, the kitchen costing row is not exactly one Chef or Mains/Pass, or a
non-manager account's job role disagrees with its access level ("PM decision
needed", with user ids). Locks: ACCESS EXCLUSIVE on `users` and `staff_roles`
taken first with a 5 s `lock_timeout` (reads and writes wait for the short
transaction; a timeout aborts with nothing applied). It is not re-runnable (the second run fails on the existing
constraint). Rollback SQL is in its header and restores previous job roles from
the audit rows. Before a live apply run the read-only pre-apply inventory at the end of
[`verify_staff_registration.sql`](verify_staff_registration.sql) (users by role
and `staff_role_id`, and the accounts that would stay unmapped) and compare it
with the migration notices. Applying needs specific PM
approval and follows the P1 migrations and the P2-P5 deployment.

Replay and verify: the workflow inserts four synthetic accounts before this
migration (a manager on Chef, a supervisor and a staff member without job
roles, a waiter), checks the mapping, runs
[`verify_staff_registration.sql`](verify_staff_registration.sql) (now P1 and P6:
Mains/Pass, NOT NULL, access-level foreign key, escalation and role-deletion
cases, three contract reports) and seeds twice. `schema_snapshot.sql` lists the
same 20 tables; its fingerprint changes with the new constraints (PGlite replay
with the synthetic data: `82710ddf29bb39dc5d265d1e851cc860`; compare against
a PostgreSQL replay, not live, until applied).

### Local fictitious seed

[`seed/staff_81_fictitious.sql`](seed/staff_81_fictitious.sql) and
[`seed/load_staff_81_fictitious.py`](seed/load_staff_81_fictitious.py) create 15
fictitious employees, one per job role: `staff81.NN@example.invalid`, passports
`TEST0000NN`, invented addresses (postcode ZZ99 9ZZ), complete profiles with the
PM pay rates, and 74 generated PDFs marked FICTITIOUS SAMPLE (five document
types each; employee 09 has no contract, to show "Contract outstanding"). PDFs
are written to the git-ignored `.local/staff_81_samples/`; the database stores
metadata only and no bucket is touched. Accounts are `inactive` with an
unusable password hash. Setting `RFS_SEED_LOCAL_PASSWORD` (12+ characters,
local only, never stored) makes them active for role testing; rerunning without
it returns them to inactive.

```
python supabase/seed/load_staff_81_fictitious.py --port 54322 --dbname postgres --user postgres
```

The loader accepts no database URL or connection string. It always connects to
`127.0.0.1` with `host` passed to psycopg2 as a keyword (never a DSN), after
deleting every `PG*` variable from its environment so libpq cannot be redirected;
`DATABASE_URL` is ignored. `--port` must be 1-65535 and `--dbname` and `--user`
must match `[A-Za-z0-9_]{1,63}`. A local role password, if any, is read from
`RFS_LOCAL_SEED_DB_PASSWORD`. Invalid options exit with a clean refusal. The SQL
refuses on its own unless the loader set `app.seed81_local`, or when users with
other email domains exist (override with `--allow-existing-users` for a local
development copy only). Reaching another database through a local tunnel or port
forward is outside what the loader can detect, so do not forward a remote
database to the local port. The CI replay seeds its throwaway database with
`psql` and the same guard settings, not with the loader. Rerunning is
idempotent. Seeding the live project is a separate release gate that needs
specific PM approval; this seed must not be used for it. Remove the data by
deleting the fictitious users' rows in `staff_documents` and `staff_profiles`
first, then the users.

Apply note (coordinator decision): a manager who already holds a Management job
role (Owner, Head Chef, Bar Manager or Restaurant Manager) keeps it. Those new
roles exist only after the P1 migration, which is not live yet, so PM Q4 (every
existing manager becomes Restaurant Manager) still covers every live manager
account. If P1 is applied and someone is assigned a Management role first, that
assignment is preserved, not overwritten; the audit rows list only accounts the
migration actually changed.
