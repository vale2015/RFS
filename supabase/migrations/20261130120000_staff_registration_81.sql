-- #81 P1 (expand only): staff organisation, staff profiles and staff documents.
-- Additive: no column, role row or constraint that the current backend relies
-- on is removed or renamed. Legacy role names (Chef, Waiter, Bartender,
-- Supervisor) and department labels are untouched; renaming Chef to Mains/Pass
-- and moving users.role to follow access_level belong to the P6 contract step.
-- The private storage bucket is created by the next migration.
--
-- Preconditions (live and replay): staff_roles holds either none of the four
-- legacy rows (empty replay database: role seeding is skipped with a notice) or
-- exactly one of each (Chef/Kitchen, Waiter/Floor, Bartender/Bar,
-- Supervisor/Management). Any other state aborts the whole transaction.
--
-- Lock and recovery notes: ALTER TABLE statements take short ACCESS EXCLUSIVE
-- locks on staff_roles and staff_chat_actions (both tiny). The migration is one
-- transaction, so a failure leaves nothing applied.
--
-- ROLLBACK (manual, only while no staff_profiles/staff_documents rows or
-- user->new-role links must be kept; dropping the tables destroys their data):
--   BEGIN;
--   DROP TABLE public.staff_documents;
--   DROP TABLE public.staff_profiles;
--   UPDATE public.users SET staff_role_id = NULL WHERE staff_role_id IN
--     (SELECT id FROM public.staff_roles WHERE costing_key IS NULL AND branch IS NOT NULL);
--   DELETE FROM public.staff_roles WHERE costing_key IS NULL AND branch IS NOT NULL;
--   UPDATE public.staff_roles SET hourly_rate = CASE costing_key   -- pre-#81 rates
--     WHEN 'kitchen_staff' THEN 14 WHEN 'floor_staff' THEN 12
--     WHEN 'bar_staff' THEN 12.5 WHEN 'supervisor_staff' THEN 16 END
--     WHERE costing_key IS NOT NULL;
--   DROP INDEX public.staff_roles_costing_key_uq, public.staff_roles_org_uq;
--   ALTER TABLE public.staff_roles DROP COLUMN branch, DROP COLUMN area,
--     DROP COLUMN access_level, DROP COLUMN costing_key, DROP COLUMN is_active,
--     DROP COLUMN sort_order, DROP COLUMN pay_type,
--     DROP COLUMN annual_salary;   -- also drops the CHECKs on those columns
--   ALTER TABLE public.staff_chat_actions
--     DROP CONSTRAINT staff_chat_actions_draft_size_81,
--     DROP CONSTRAINT staff_chat_actions_draft_keys_81;
--   ALTER TABLE public.staff_chat_actions ADD CONSTRAINT staff_chat_actions_draft_size_81_rb
--     CHECK (octet_length(draft::text) <= 2048);
--   ALTER TABLE public.staff_chat_actions ADD CONSTRAINT staff_chat_actions_draft_keys_81_rb
--     CHECK (draft - ARRAY['full_name','email','application_role','staff_role_id']::text[] = '{}'::jsonb);
--   ALTER TABLE public.staff_chat_actions ALTER COLUMN expires_at
--     SET DEFAULT (now() + interval '15 minutes');
--   COMMIT;
-- Roll back only after confirming no draft exceeds the old limits (delete or
-- expire such drafts first). The old backend never reads the new objects.
BEGIN;

-- 1. Staff organisation columns -------------------------------------------
ALTER TABLE public.staff_roles
    ADD COLUMN IF NOT EXISTS branch text,
    ADD COLUMN IF NOT EXISTS area text,
    ADD COLUMN IF NOT EXISTS access_level text,
    ADD COLUMN IF NOT EXISTS costing_key text,
    ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS pay_type text NOT NULL DEFAULT 'hourly',
    ADD COLUMN IF NOT EXISTS annual_salary numeric(12, 2);

-- branch/access_level stay nullable so an unknown, unclassified live row cannot
-- block the expand step; the verify script reports any such row.
ALTER TABLE public.staff_roles
    ADD CONSTRAINT staff_roles_branch_check
        CHECK (branch IS NULL OR branch IN ('Front of house', 'Kitchen', 'Management')),
    ADD CONSTRAINT staff_roles_area_check
        CHECK (area IS NULL OR area IN ('Bar', 'Restaurant')),
    ADD CONSTRAINT staff_roles_branch_area_check
        CHECK (branch IS NULL OR ((branch = 'Front of house') = (area IS NOT NULL))),
    ADD CONSTRAINT staff_roles_access_level_check
        CHECK (access_level IS NULL OR access_level IN ('manager', 'supervisor', 'staff')),
    ADD CONSTRAINT staff_roles_management_access_check
        CHECK (branch IS DISTINCT FROM 'Management' OR access_level = 'manager'),
    ADD CONSTRAINT staff_roles_pay_check CHECK (
        (pay_type = 'hourly' AND annual_salary IS NULL)
        OR (pay_type = 'fixed' AND annual_salary > 0 AND hourly_rate = 0)),
    ADD CONSTRAINT staff_roles_costing_key_check
        CHECK (costing_key IS NULL OR costing_key IN
            ('kitchen_staff', 'floor_staff', 'bar_staff', 'supervisor_staff'));

CREATE UNIQUE INDEX staff_roles_org_uq
    ON public.staff_roles (branch, coalesce(area, ''), role_name)
    WHERE branch IS NOT NULL;
CREATE UNIQUE INDEX staff_roles_costing_key_uq
    ON public.staff_roles (costing_key) WHERE costing_key IS NOT NULL;

-- Legacy rows keep id, role_name and department; they gain the PM pay rate,
-- their target organisation and the costing key the later backend step will use.
DO $$
DECLARE
    legacy_found integer;
BEGIN
    SELECT count(*) INTO legacy_found FROM public.staff_roles
    WHERE (role_name, department) IN
        (('Chef', 'Kitchen'), ('Waiter', 'Floor'),
         ('Bartender', 'Bar'), ('Supervisor', 'Management'));
    IF legacy_found = 0 THEN
        RAISE NOTICE 'No legacy staff_roles rows found; role seeding skipped (empty replay database).';
        RETURN;
    END IF;
    IF legacy_found <> 4 OR EXISTS (
        SELECT 1 FROM public.staff_roles
        WHERE (role_name, department) IN
            (('Chef', 'Kitchen'), ('Waiter', 'Floor'),
             ('Bartender', 'Bar'), ('Supervisor', 'Management'))
        GROUP BY role_name, department HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'staff_roles drift: expected exactly one of each of the four legacy roles, found %', legacy_found;
    END IF;

    UPDATE public.staff_roles SET branch = 'Kitchen', area = NULL,
        access_level = 'staff', costing_key = 'kitchen_staff', sort_order = 35,
        hourly_rate = 16.00
    WHERE role_name = 'Chef' AND department = 'Kitchen';
    UPDATE public.staff_roles SET branch = 'Front of house', area = 'Restaurant',
        access_level = 'staff', costing_key = 'floor_staff', sort_order = 21,
        hourly_rate = 13.25
    WHERE role_name = 'Waiter' AND department = 'Floor';
    UPDATE public.staff_roles SET branch = 'Front of house', area = 'Bar',
        access_level = 'staff', costing_key = 'bar_staff', sort_order = 10,
        hourly_rate = 13.50
    WHERE role_name = 'Bartender' AND department = 'Bar';
    UPDATE public.staff_roles SET branch = 'Front of house', area = 'Restaurant',
        access_level = 'supervisor', costing_key = 'supervisor_staff', sort_order = 20,
        hourly_rate = 15.00
    WHERE role_name = 'Supervisor' AND department = 'Management';

    -- PM pay rates (30 November 2026) apply to all 15 roles: hourly for
    -- non-Management (hourly_rate), fixed annual for Management (pay_type =
    -- 'fixed', annual_salary, hourly_rate = 0). P3 converts fixed salaries to an
    -- hourly cost. The legacy four were updated above, so the staff-cost
    -- figures for them change by PM decision. New roles copy only the shift
    -- length of the closest legacy role; costing_key stays NULL for them.
    INSERT INTO public.staff_roles
        (role_name, department, hourly_rate, standard_shift_hours,
         branch, area, access_level, is_active, sort_order, pay_type, annual_salary)
    SELECT n.role_name, n.department, n.hourly_rate, src.standard_shift_hours,
           n.branch, n.area, n.access_level, true, n.sort_order,
           CASE WHEN n.annual_salary IS NULL THEN 'hourly' ELSE 'fixed' END,
           n.annual_salary
    FROM (VALUES
        ('Bar Commis',         'Bar',        'Front of house', 'Bar',        'staff',   11, 'bar_staff',        12.75, NULL::numeric),
        ('Commis',             'Floor',      'Front of house', 'Restaurant', 'staff',   22, 'floor_staff',      12.75, NULL),
        ('Starters',           'Kitchen',    'Kitchen',        NULL,         'staff',   30, 'kitchen_staff',    14.00, NULL),
        ('Pizza',              'Kitchen',    'Kitchen',        NULL,         'staff',   31, 'kitchen_staff',    14.00, NULL),
        ('Dessert',            'Kitchen',    'Kitchen',        NULL,         'staff',   32, 'kitchen_staff',    14.50, NULL),
        ('Kitchen Porter',     'Kitchen',    'Kitchen',        NULL,         'staff',   33, 'kitchen_staff',    12.75, NULL),
        ('Pasta',              'Kitchen',    'Kitchen',        NULL,         'staff',   34, 'kitchen_staff',    14.50, NULL),
        ('Owner',              'Management', 'Management',     NULL,         'manager', 40, 'supervisor_staff', 0,     60000),
        ('Restaurant Manager', 'Management', 'Management',     NULL,         'manager', 41, 'supervisor_staff', 0,     42000),
        ('Bar Manager',        'Management', 'Management',     NULL,         'manager', 42, 'supervisor_staff', 0,     36000),
        ('Head Chef',          'Management', 'Management',     NULL,         'manager', 43, 'kitchen_staff',    0,     45000)
    ) AS n(role_name, department, branch, area, access_level, sort_order, copy_from, hourly_rate, annual_salary)
    JOIN public.staff_roles src ON src.costing_key = n.copy_from
    WHERE NOT EXISTS (
        SELECT 1 FROM public.staff_roles e
        WHERE e.branch = n.branch AND coalesce(e.area, '') = coalesce(n.area, '')
          AND e.role_name = n.role_name);
END $$;

-- 2. Widen staff-chat drafts ----------------------------------------------
-- The original CHECKs were unnamed; find them by definition. application_role
-- stays allowed until the chat service stops sending it (P5/P6).
DO $$
DECLARE c record;
BEGIN
    FOR c IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.staff_chat_actions'::regclass AND contype = 'c'
          AND (pg_get_constraintdef(oid) LIKE '%octet_length%'
            OR pg_get_constraintdef(oid) LIKE '%application_role%')
    LOOP
        EXECUTE format('ALTER TABLE public.staff_chat_actions DROP CONSTRAINT %I', c.conname);
    END LOOP;
    -- Postgres stores the old check as octet_length((draft)::text), so match on
    -- the function name only; fail the whole migration if any such check remains.
    IF EXISTS (SELECT 1 FROM pg_constraint
               WHERE conrelid = 'public.staff_chat_actions'::regclass AND contype = 'c'
                 AND (pg_get_constraintdef(oid) LIKE '%octet_length%'
                   OR pg_get_constraintdef(oid) LIKE '%application_role%')) THEN
        RAISE EXCEPTION 'Old staff_chat_actions draft check still present';
    END IF;
END $$;
ALTER TABLE public.staff_chat_actions
    ADD CONSTRAINT staff_chat_actions_draft_size_81
        CHECK (octet_length(draft::text) <= 4096),
    ADD CONSTRAINT staff_chat_actions_draft_keys_81
        CHECK (draft - ARRAY['full_name', 'email', 'application_role', 'staff_role_id',
            'given_name', 'family_name', 'date_of_birth', 'passport_number',
            'address_line1', 'address_line2', 'city', 'postcode', 'country',
            'start_date', 'salary_type', 'salary_amount', 'probation_months']::text[]
            = '{}'::jsonb);
ALTER TABLE public.staff_chat_actions
    ALTER COLUMN expires_at SET DEFAULT (now() + interval '30 minutes');

-- 3. Sensitive profile data (server-only; never in users) -------------------
CREATE TABLE public.staff_profiles (
    user_id bigint PRIMARY KEY REFERENCES public.users(id) ON DELETE RESTRICT,
    given_name text NOT NULL CHECK (char_length(btrim(given_name)) BETWEEN 1 AND 100),
    family_name text NOT NULL CHECK (char_length(btrim(family_name)) BETWEEN 1 AND 100),
    date_of_birth date NOT NULL CHECK (date_of_birth > DATE '1900-01-01'),
    passport_number text NOT NULL CHECK (passport_number ~ '^[A-Z0-9]{5,20}$'),
    address_line1 text NOT NULL CHECK (char_length(btrim(address_line1)) BETWEEN 1 AND 200),
    address_line2 text CHECK (address_line2 IS NULL OR char_length(address_line2) <= 200),
    city text NOT NULL CHECK (char_length(btrim(city)) BETWEEN 1 AND 100),
    postcode text NOT NULL CHECK (char_length(btrim(postcode)) BETWEEN 1 AND 20),
    country text NOT NULL DEFAULT 'GB' CHECK (country ~ '^[A-Z]{2}$'),
    start_date date NOT NULL,
    salary_type text NOT NULL CHECK (salary_type IN ('hourly', 'fixed')),
    salary_amount numeric(12, 2) NOT NULL CHECK (salary_amount > 0),
    probation_months smallint NOT NULL CHECK (probation_months BETWEEN 0 AND 12),
    employment_end_date date,
    -- Profile data is kept as long as the longest document rule (end + 6 years).
    retention_until date,
    -- Actor links tolerate hard deletion of an actor account (SET NULL), so
    -- these two are the only nullable columns besides the optional ones above.
    created_by bigint REFERENCES public.users(id) ON DELETE SET NULL,
    updated_by bigint REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (employment_end_date IS NULL OR employment_end_date >= start_date),
    CHECK (retention_until IS NULL OR employment_end_date IS NOT NULL)
);
CREATE INDEX staff_profiles_retention_idx
    ON public.staff_profiles (retention_until) WHERE retention_until IS NOT NULL;

-- 4. Document metadata (files live in the private bucket, never in Postgres) -
-- "Contract outstanding" = an account with a profile and no stored
-- employment_contract row; see verify_staff_registration.sql for the query.
CREATE TABLE public.staff_documents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id bigint REFERENCES public.users(id) ON DELETE RESTRICT,
    -- SET NULL keeps the metadata when a draft (or its actor, via cascade) is
    -- deleted, so a pending file can still be found and purged from the bucket.
    -- Such a row has no owner and is counted by the orphan report. There is
    -- deliberately no "user or draft must be set" check: it would make those
    -- deletions fail. 'stored' still requires user_id (check below).
    chat_action_id uuid REFERENCES public.staff_chat_actions(id) ON DELETE SET NULL,
    doc_type text NOT NULL CHECK (doc_type IN
        ('passport', 'right_to_work', 'tax_number', 'employment_contract', 'cv')),
    state text NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'stored', 'superseded', 'deleted')),
    storage_key text NOT NULL UNIQUE
        CHECK (storage_key ~ '^documents/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    content_type text NOT NULL
        CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
    size_bytes bigint NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 4194304),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    original_filename text NOT NULL CHECK (char_length(original_filename) BETWEEN 1 AND 120),
    uploaded_by bigint REFERENCES public.users(id) ON DELETE SET NULL,
    uploaded_at timestamptz NOT NULL DEFAULT now(),
    retention_until date,
    deleted_at timestamptz,
    CHECK (state <> 'stored' OR user_id IS NOT NULL),
    CHECK ((state = 'deleted') = (deleted_at IS NOT NULL))
);
-- One current document per type; replacing supersedes, never overwrites.
CREATE UNIQUE INDEX staff_documents_one_stored_uq
    ON public.staff_documents (user_id, doc_type) WHERE state = 'stored';
-- A retry for the same draft and type supersedes the pending upload.
CREATE UNIQUE INDEX staff_documents_one_pending_uq
    ON public.staff_documents (chat_action_id, doc_type)
    WHERE state = 'pending' AND chat_action_id IS NOT NULL;
CREATE INDEX staff_documents_user_idx ON public.staff_documents (user_id);
CREATE INDEX staff_documents_chat_action_idx
    ON public.staff_documents (chat_action_id) WHERE chat_action_id IS NOT NULL;
CREATE INDEX staff_documents_retention_idx
    ON public.staff_documents (retention_until) WHERE retention_until IS NOT NULL;

-- Server-only: RLS on and no policy. Only the backend's server-side role reads.
ALTER TABLE public.staff_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.staff_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.staff_documents FROM PUBLIC, anon, authenticated;

COMMIT;
