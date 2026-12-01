-- #81 P6 (contract): finish the staff organisation after P1 (expand) and P2-P5.
--
--  1. Renames the legacy Chef role in place to Mains/Pass (id, costing_key,
--     department, hourly_rate and shift hours are kept, so staff-cost figures
--     are unchanged; only the role label differs). Waiter, Bartender and
--     Supervisor already carry their final names.
--  2. Maps existing accounts to job roles (PM Q4, 30 November 2026): every
--     account with users.role = 'manager' whose job role is not already a
--     Management role becomes Restaurant Manager; a supervisor account with no
--     job role becomes Supervisor. A manager already holding a Management role
--     (for example one assigned through the new #81 flow) is kept. A staff
--     account with no job role keeps none: nothing identifies its role, and the
--     verify script reports the count for Management to complete.
--  3. Enforces access-level consistency: users (staff_role_id, role) must match
--     staff_roles (id, access_level), manager access is held only by the
--     Management branch, and branch / access_level become NOT NULL.
--
-- Aborts (whole transaction, nothing applied) when staff_roles is not the 15
-- organised rows from P1, the kitchen costing row is not exactly one Chef or
-- Mains/Pass row, or a non-manager account's job role disagrees with its
-- access level (that needs a PM decision, not a guess). An empty staff_roles
-- table (fresh replay without legacy rows) skips the data steps.
--
-- Locks: the migration takes ACCESS EXCLUSIVE on users and staff_roles up front
-- and holds them to the end of the one transaction, so reads and writes on both
-- tables wait for the few milliseconds it runs. Taking the strongest lock first
-- avoids a later lock upgrade (SET NOT NULL, ADD CONSTRAINT and the foreign key
-- need it), which could deadlock against a concurrent session. lock_timeout of
-- 5 s makes the migration fail cleanly (nothing applied) instead of queueing
-- every other query behind a long-running transaction; just rerun it.
-- The foreign key validates each users row once (tiny table).
--
-- Recovery: the account remapping writes one staff_account_audit row per
-- changed account (action 'staff_role_contract_81', metadata holds only the
-- previous and new staff_role_id). ROLLBACK (manual, in this order):
--   BEGIN;
--   ALTER TABLE public.users DROP CONSTRAINT users_job_role_access_fk;
--   ALTER TABLE public.staff_roles
--     DROP CONSTRAINT staff_roles_id_access_level_uq,
--     DROP CONSTRAINT staff_roles_manager_branch_check,
--     ALTER COLUMN branch DROP NOT NULL, ALTER COLUMN access_level DROP NOT NULL;
--   UPDATE public.staff_roles SET role_name = 'Chef'
--     WHERE role_name = 'Mains/Pass' AND costing_key = 'kitchen_staff';
--   -- Restore each remapped account's previous job role from the audit trail:
--   UPDATE public.users u SET staff_role_id = (a.metadata ->> 'from_staff_role_id')::bigint
--     FROM public.staff_account_audit a
--     WHERE a.action = 'staff_role_contract_81' AND a.target_user_id = u.id;
--   COMMIT;
-- The rename and remap are data changes; rolling back before the backend stops
-- expecting Mains/Pass is safe because the backend accepts the Chef alias.
-- Historical forecast snapshots keep the old role label (they are immutable).
BEGIN;

SET LOCAL lock_timeout = '5s';
LOCK TABLE public.users, public.staff_roles IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
    roles_total integer;
    kitchen_rows integer;
    manager_roles integer;
    supervisor_roles integer;
    mismatched integer;
    mismatched_ids text;
    unmapped_staff integer;
    remapped integer;
    manager_target bigint;
    supervisor_target bigint;
BEGIN
    SELECT count(*) INTO roles_total FROM public.staff_roles;
    IF roles_total = 0 THEN
        RAISE NOTICE 'staff_roles is empty; role rename and account mapping skipped (empty replay database).';
        RETURN;
    END IF;

    IF roles_total <> 15
       OR EXISTS (SELECT 1 FROM public.staff_roles WHERE branch IS NULL OR access_level IS NULL) THEN
        RAISE EXCEPTION 'staff_roles drift: expected the 15 organised roles from the P1 migration, found % rows (some may be unclassified)', roles_total;
    END IF;

    SELECT count(*) INTO kitchen_rows FROM public.staff_roles
    WHERE costing_key = 'kitchen_staff' AND branch = 'Kitchen'
      AND role_name IN ('Chef', 'Mains/Pass');
    IF kitchen_rows <> 1
       OR (SELECT count(*) FROM public.staff_roles WHERE role_name IN ('Chef', 'Mains/Pass')) <> 1 THEN
        RAISE EXCEPTION 'staff_roles drift: expected exactly one Chef or Mains/Pass kitchen costing row';
    END IF;

    SELECT count(*), min(id) INTO manager_roles, manager_target FROM public.staff_roles
    WHERE role_name = 'Restaurant Manager' AND branch = 'Management' AND access_level = 'manager';
    SELECT count(*), min(id) INTO supervisor_roles, supervisor_target FROM public.staff_roles
    WHERE role_name = 'Supervisor' AND branch = 'Front of house' AND area = 'Restaurant'
      AND access_level = 'supervisor' AND costing_key = 'supervisor_staff';
    IF manager_roles <> 1 OR supervisor_roles <> 1 THEN
        RAISE EXCEPTION 'staff_roles drift: Restaurant Manager and Supervisor must each exist exactly once';
    END IF;

    -- Unexpected account data: an access level the roles do not know, or a
    -- non-manager account whose job role grants a different access level.
    IF EXISTS (SELECT 1 FROM public.users WHERE role NOT IN ('manager', 'supervisor', 'staff')) THEN
        RAISE EXCEPTION 'users contains an unsupported role value; resolve it before the contract step';
    END IF;
    SELECT count(*), string_agg(u.id::text, ',' ORDER BY u.id) INTO mismatched, mismatched_ids
    FROM public.users u JOIN public.staff_roles r ON r.id = u.staff_role_id
    WHERE u.role <> 'manager' AND u.role <> r.access_level;
    IF mismatched > 0 THEN
        RAISE EXCEPTION 'PM decision needed: % non-manager account(s) have a job role that disagrees with their access level (user ids: %)',
            mismatched, left(mismatched_ids, 200);
    END IF;

    -- 1. Rename in place; ids and costing_key are untouched.
    UPDATE public.staff_roles SET role_name = 'Mains/Pass'
    WHERE role_name = 'Chef' AND costing_key = 'kitchen_staff' AND branch = 'Kitchen';

    -- 2. Account mapping, recorded for recovery. Managers outside the
    -- Management branch (or with no job role) become Restaurant Manager.
    WITH targets AS (
        SELECT u.id, u.staff_role_id AS old_role_id,
               CASE WHEN u.role = 'manager' THEN manager_target ELSE supervisor_target END AS new_role_id
        FROM public.users u
        WHERE (u.role = 'manager' AND NOT EXISTS (
                   SELECT 1 FROM public.staff_roles r
                   WHERE r.id = u.staff_role_id AND r.branch = 'Management'))
           OR (u.role = 'supervisor' AND u.staff_role_id IS NULL)
    ), changed AS (
        UPDATE public.users u SET staff_role_id = t.new_role_id, updated_at = now()
        FROM targets t WHERE u.id = t.id
        RETURNING u.id
    ), audited AS (
        INSERT INTO public.staff_account_audit (actor_user_id, target_user_id, action, metadata)
        SELECT NULL, t.id, 'staff_role_contract_81',
               jsonb_build_object('from_staff_role_id', t.old_role_id,
                                  'to_staff_role_id', t.new_role_id)
        FROM targets t JOIN changed c ON c.id = t.id
        RETURNING 1
    )
    SELECT count(*) INTO remapped FROM audited;

    SELECT count(*) INTO unmapped_staff FROM public.users
    WHERE role = 'staff' AND staff_role_id IS NULL;
    RAISE NOTICE 'Contract step: % account(s) remapped; % staff account(s) have no job role and need Management to assign one.',
        remapped, unmapped_staff;
END $$;

-- 3. Access-level consistency ------------------------------------------------
ALTER TABLE public.staff_roles
    ALTER COLUMN branch SET NOT NULL,
    ALTER COLUMN access_level SET NOT NULL;
ALTER TABLE public.staff_roles
    ADD CONSTRAINT staff_roles_manager_branch_check
        CHECK (access_level <> 'manager' OR branch = 'Management'),
    ADD CONSTRAINT staff_roles_id_access_level_uq UNIQUE (id, access_level);

-- users.role (system access) must equal the job role's access level. Rows with
-- no job role are not constrained (MATCH SIMPLE). Deleting a job role clears
-- only staff_role_id, never role. Requires PostgreSQL 15+ (Supabase runs 17).
ALTER TABLE public.users
    ADD CONSTRAINT users_job_role_access_fk
        FOREIGN KEY (staff_role_id, role)
        REFERENCES public.staff_roles (id, access_level)
        ON DELETE SET NULL (staff_role_id);

COMMIT;
