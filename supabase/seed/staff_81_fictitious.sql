-- #81 P6: LOCAL-ONLY fictitious staff (15 employees, one per job role).
-- Do not run this file by hand and never against a shared or live database.
-- Use supabase/seed/load_staff_81_fictitious.py, which checks that the database
-- URL is local, sets the session settings read below and runs this file in one
-- transaction. The refusal is enforced here too: the script raises unless the
-- loader set app.seed81_local = 'LOCAL_ONLY'.
--
-- Everything is fictional. Emails use the reserved example.invalid domain,
-- passports are TEST0000NN, addresses are invented (postcode ZZ99 9ZZ), and each
-- document is a generated PDF marked FICTITIOUS SAMPLE that stays on the local
-- disk (metadata only here; no storage bucket is touched). Accounts are
-- inactive with an unusable password hash unless the loader passes a local-only
-- password hash (then they are active, for role testing).
--
-- Idempotent: rerunning updates the same 15 emails, profiles and document
-- metadata and creates no duplicates. Employee 09 (Kitchen Porter) has no
-- signed contract, to exercise "Contract outstanding" (PM Q1).
--
-- Session settings (all set by the loader; none contain real data):
--   app.seed81_local           must be 'LOCAL_ONLY'
--   app.seed81_allow_users     'yes' lets the seed run when users with other
--                              email domains exist (default: refuse)
--   app.seed81_password_hash   optional hash of a local-only test password
--   app.seed81_manifest        optional JSON {"NN:doc_type": {"sha256","size"}}
--                              with the generated PDFs' real hashes and sizes
-- Remove: delete the example.invalid users' rows in staff_documents and
-- staff_profiles first (both are ON DELETE RESTRICT), then the users.
DO $$
BEGIN
    IF coalesce(current_setting('app.seed81_local', true), '') <> 'LOCAL_ONLY' THEN
        RAISE EXCEPTION 'Refusing to seed: run supabase/seed/load_staff_81_fictitious.py against a local database';
    END IF;
    IF EXISTS (SELECT 1 FROM public.users WHERE lower(email) NOT LIKE '%@example.invalid')
       AND coalesce(current_setting('app.seed81_allow_users', true), '') <> 'yes' THEN
        RAISE EXCEPTION 'Refusing to seed: users with real-looking email domains exist (looks like a shared database). Pass --allow-existing-users only for a local development copy.';
    END IF;
    IF (SELECT count(*) FROM public.staff_roles WHERE branch IS NOT NULL) <> 15
       OR NOT EXISTS (SELECT 1 FROM public.staff_roles WHERE role_name = 'Mains/Pass') THEN
        RAISE EXCEPTION 'Refusing to seed: the #81 P1 and P6 migrations are not applied';
    END IF;
END $$;

CREATE TEMP TABLE seed81_employee AS
SELECT * FROM (VALUES
    (1,  'Bea',  'Testwood',    'Bartender',          DATE '1998-03-14', DATE '2024-02-05', 3),
    (2,  'Cal',  'Sampleton',   'Bar Commis',         DATE '2003-07-21', DATE '2025-05-12', 3),
    (3,  'Dee',  'Placeholder', 'Supervisor',         DATE '1992-11-02', DATE '2022-09-19', 6),
    (4,  'Eli',  'Mockridge',   'Waiter',             DATE '1999-05-30', DATE '2024-06-03', 3),
    (5,  'Fay',  'Demoson',     'Commis',             DATE '2004-01-09', DATE '2025-09-01', 3),
    (6,  'Gus',  'Fakeman',     'Starters',           DATE '1995-08-17', DATE '2023-04-10', 3),
    (7,  'Hana', 'Trialby',     'Pizza',              DATE '1997-12-25', DATE '2023-10-02', 3),
    (8,  'Ivo',  'Specimen',    'Dessert',            DATE '2000-02-28', DATE '2024-01-15', 3),
    (9,  'Jo',   'Dummerton',   'Kitchen Porter',     DATE '2002-09-06', DATE '2025-03-24', 1),
    (10, 'Kit',  'Samplewick',  'Pasta',              DATE '1994-04-19', DATE '2022-11-07', 3),
    (11, 'Lou',  'Exemplar',    'Mains/Pass',         DATE '1991-06-11', DATE '2021-08-16', 6),
    (12, 'Max',  'Testington',  'Owner',              DATE '1985-10-03', DATE '2020-01-06', 6),
    (13, 'Nia',  'Fictiva',     'Restaurant Manager', DATE '1988-03-27', DATE '2021-02-01', 6),
    (14, 'Oz',   'Mockford',    'Bar Manager',        DATE '1990-07-08', DATE '2021-06-14', 6),
    (15, 'Pru',  'Samplestone', 'Head Chef',          DATE '1987-12-12', DATE '2020-09-07', 6)
) AS e(n, given_name, family_name, role_name, date_of_birth, start_date, probation_months);

-- Accounts: unusable hash and inactive unless a local-only password hash was given.
INSERT INTO public.users (full_name, email, password_hash, role, status, staff_role_id, activated_at)
SELECT e.given_name || ' ' || e.family_name,
       'staff81.' || lpad(e.n::text, 2, '0') || '@example.invalid',
       coalesce(nullif(current_setting('app.seed81_password_hash', true), ''),
                'pbkdf2:sha256:600000$fictitious$' || repeat('0', 64)),
       r.access_level,
       CASE WHEN nullif(current_setting('app.seed81_password_hash', true), '') IS NULL
            THEN 'inactive' ELSE 'active' END,
       r.id,
       CASE WHEN nullif(current_setting('app.seed81_password_hash', true), '') IS NULL
            THEN NULL ELSE now() END
FROM seed81_employee e
JOIN public.staff_roles r ON r.role_name = e.role_name AND r.branch IS NOT NULL
ON CONFLICT (email) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    password_hash = EXCLUDED.password_hash,
    role = EXCLUDED.role,
    status = EXCLUDED.status,
    staff_role_id = EXCLUDED.staff_role_id,
    activated_at = EXCLUDED.activated_at,
    session_version = public.users.session_version + 1,
    updated_at = now();

DO $$
BEGIN
    IF (SELECT count(*) FROM public.users WHERE email LIKE 'staff81.__@example.invalid') <> 15 THEN
        RAISE EXCEPTION 'Expected 15 fictitious accounts (is a job role missing?)';
    END IF;
END $$;

-- Complete profiles: pay comes from the role (hourly rate or annual salary).
INSERT INTO public.staff_profiles
    (user_id, given_name, family_name, date_of_birth, passport_number,
     address_line1, address_line2, city, postcode, country, start_date,
     salary_type, salary_amount, probation_months)
SELECT u.id, e.given_name, e.family_name, e.date_of_birth,
       'TEST0000' || lpad(e.n::text, 2, '0'),
       e.n || ' Fictitious Way', 'Flat ' || e.n || ' (sample)', 'Testville', 'ZZ99 9ZZ', 'GB',
       e.start_date,
       CASE r.pay_type WHEN 'fixed' THEN 'fixed' ELSE 'hourly' END,
       CASE r.pay_type WHEN 'fixed' THEN r.annual_salary ELSE r.hourly_rate END,
       e.probation_months
FROM seed81_employee e
JOIN public.users u ON u.email = 'staff81.' || lpad(e.n::text, 2, '0') || '@example.invalid'
JOIN public.staff_roles r ON r.id = u.staff_role_id
ON CONFLICT (user_id) DO UPDATE SET
    given_name = EXCLUDED.given_name, family_name = EXCLUDED.family_name,
    date_of_birth = EXCLUDED.date_of_birth, passport_number = EXCLUDED.passport_number,
    address_line1 = EXCLUDED.address_line1, address_line2 = EXCLUDED.address_line2,
    city = EXCLUDED.city, postcode = EXCLUDED.postcode, country = EXCLUDED.country,
    start_date = EXCLUDED.start_date, salary_type = EXCLUDED.salary_type,
    salary_amount = EXCLUDED.salary_amount, probation_months = EXCLUDED.probation_months,
    updated_at = now();

-- Document metadata for the generated sample PDFs (files live on local disk,
-- never in a bucket). Real hashes and sizes arrive from the loader's manifest;
-- without it a stable placeholder is stored.
INSERT INTO public.staff_documents
    (user_id, doc_type, state, storage_key, content_type, size_bytes, sha256,
     original_filename)
SELECT u.id, d.doc_type, 'stored',
       'documents/' || md5('staff81-seed-' || e.n || '-' || d.doc_type)::uuid::text,
       'application/pdf',
       coalesce((nullif(current_setting('app.seed81_manifest', true), '')::jsonb
                 -> (lpad(e.n::text, 2, '0') || ':' || d.doc_type) ->> 'size')::bigint, 1024),
       coalesce(nullif(current_setting('app.seed81_manifest', true), '')::jsonb
                 -> (lpad(e.n::text, 2, '0') || ':' || d.doc_type) ->> 'sha256',
                encode(sha256(convert_to('FICTITIOUS SAMPLE ' || e.n || ' ' || d.doc_type, 'UTF8')), 'hex')),
       'FICTITIOUS_SAMPLE_' || d.doc_type || '.pdf'
FROM seed81_employee e
JOIN public.users u ON u.email = 'staff81.' || lpad(e.n::text, 2, '0') || '@example.invalid'
CROSS JOIN (VALUES ('passport'), ('right_to_work'), ('tax_number'),
                   ('employment_contract'), ('cv')) AS d(doc_type)
WHERE NOT (e.n = 9 AND d.doc_type = 'employment_contract')
ON CONFLICT (storage_key) DO UPDATE SET
    size_bytes = EXCLUDED.size_bytes, sha256 = EXCLUDED.sha256, state = 'stored',
    deleted_at = NULL;

DROP TABLE seed81_employee;
