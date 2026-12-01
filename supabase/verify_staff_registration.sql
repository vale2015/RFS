-- #81 P1 + P6 verification. Disposable replay database only (fixtures roll back).
-- Replay precondition: staff_roles must hold the four legacy rows BEFORE
-- 20261130120000 runs (live has them; an empty replay needs synthetic
-- Chef/Kitchen, Waiter/Floor, Bartender/Bar, Supervisor/Management rows).
-- Run it after 20261201120000 (contract): Chef is then Mains/Pass.
-- The storage bucket check runs only where a storage schema exists.
BEGIN;
DO $$
DECLARE
    actor_id bigint;
    role_id bigint;
    action_id uuid := '81000000-0000-4000-8000-000000000001';
    doc_a uuid := '81000000-0000-4000-8000-0000000000a1';
    n integer;
    other_user bigint;
    other_action uuid := '81000000-0000-4000-8000-000000000002';
    doc_b uuid := '81000000-0000-4000-8000-0000000000b1';
    doc_c uuid := '81000000-0000-4000-8000-0000000000c1';
    d jsonb;
BEGIN
    -- Roles: 15, with the plan's branch / area / access level.
    IF (SELECT count(*) FROM public.staff_roles WHERE branch IS NOT NULL) <> 15 THEN
        RAISE EXCEPTION 'Expected 15 organised staff roles, found %',
            (SELECT count(*) FROM public.staff_roles WHERE branch IS NOT NULL);
    END IF;
    IF EXISTS (SELECT 1 FROM public.staff_roles WHERE branch IS NULL OR access_level IS NULL) THEN
        RAISE EXCEPTION 'Unclassified staff_roles row present (live drift)';
    END IF;
    SELECT count(*) INTO n FROM public.staff_roles r
    JOIN (VALUES
        ('Front of house', 'Bar', 'Bartender', 'staff'),
        ('Front of house', 'Bar', 'Bar Commis', 'staff'),
        ('Front of house', 'Restaurant', 'Supervisor', 'supervisor'),
        ('Front of house', 'Restaurant', 'Waiter', 'staff'),
        ('Front of house', 'Restaurant', 'Commis', 'staff'),
        ('Kitchen', NULL, 'Starters', 'staff'),
        ('Kitchen', NULL, 'Pizza', 'staff'),
        ('Kitchen', NULL, 'Dessert', 'staff'),
        ('Kitchen', NULL, 'Kitchen Porter', 'staff'),
        ('Kitchen', NULL, 'Pasta', 'staff'),
        ('Kitchen', NULL, 'Mains/Pass', 'staff'),  -- renamed from Chef by the P6 contract
        ('Management', NULL, 'Owner', 'manager'),
        ('Management', NULL, 'Restaurant Manager', 'manager'),
        ('Management', NULL, 'Bar Manager', 'manager'),
        ('Management', NULL, 'Head Chef', 'manager')
    ) AS e(branch, area, role_name, access_level)
      ON r.branch = e.branch AND r.area IS NOT DISTINCT FROM e.area
     AND r.role_name = e.role_name AND r.access_level = e.access_level;
    IF n <> 15 THEN RAISE EXCEPTION 'Role organisation mismatch: % of 15 match', n; END IF;
    -- Legacy rows keep names/departments and gain exactly the four costing keys.
    IF (SELECT count(*) FROM public.staff_roles WHERE costing_key IS NOT NULL) <> 4
       OR NOT EXISTS (SELECT 1 FROM public.staff_roles WHERE costing_key = 'kitchen_staff' AND role_name = 'Mains/Pass' AND department = 'Kitchen')
       OR NOT EXISTS (SELECT 1 FROM public.staff_roles WHERE costing_key = 'floor_staff' AND role_name = 'Waiter' AND department = 'Floor')
       OR NOT EXISTS (SELECT 1 FROM public.staff_roles WHERE costing_key = 'bar_staff' AND role_name = 'Bartender' AND department = 'Bar')
       OR NOT EXISTS (SELECT 1 FROM public.staff_roles WHERE costing_key = 'supervisor_staff' AND role_name = 'Supervisor' AND department = 'Management') THEN
        RAISE EXCEPTION 'Legacy costing_key mapping is wrong';
    END IF;
    BEGIN
        INSERT INTO public.staff_roles(role_name, department, hourly_rate, standard_shift_hours, branch, area, access_level)
        VALUES ('Dup', 'Kitchen', 1, 1, 'Kitchen', NULL, 'staff'),
               ('Dup', 'Kitchen', 1, 1, 'Kitchen', NULL, 'staff');
        RAISE EXCEPTION 'Expected duplicate role rejection';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.staff_roles(role_name, department, hourly_rate, standard_shift_hours, branch, access_level)
        VALUES ('Bad', 'Management', 1, 1, 'Management', 'staff');
        RAISE EXCEPTION 'Expected Management access rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;

    -- Pay rates (PM, 30 November 2026): hourly for non-Management, fixed annual
    -- for Management; fixed roles store hourly_rate 0 and the annual salary.
    SELECT count(*) INTO n FROM public.staff_roles r
    JOIN (VALUES
        ('Bar Commis', 'hourly', 12.75, NULL::numeric), ('Bartender', 'hourly', 13.50, NULL),
        ('Commis', 'hourly', 12.75, NULL), ('Waiter', 'hourly', 13.25, NULL),
        ('Supervisor', 'hourly', 15.00, NULL), ('Kitchen Porter', 'hourly', 12.75, NULL),
        ('Starters', 'hourly', 14.00, NULL), ('Pizza', 'hourly', 14.00, NULL),
        ('Pasta', 'hourly', 14.50, NULL), ('Dessert', 'hourly', 14.50, NULL),
        ('Mains/Pass', 'hourly', 16.00, NULL),
        ('Bar Manager', 'fixed', 0, 36000), ('Restaurant Manager', 'fixed', 0, 42000),
        ('Head Chef', 'fixed', 0, 45000), ('Owner', 'fixed', 0, 60000)
    ) AS e(role_name, pay_type, hourly_rate, annual_salary)
      ON r.role_name = e.role_name AND r.pay_type = e.pay_type
     AND r.hourly_rate = e.hourly_rate
     AND r.annual_salary IS NOT DISTINCT FROM e.annual_salary;
    IF n <> 15 THEN RAISE EXCEPTION 'Pay rate mismatch: % of 15 roles match', n; END IF;
    BEGIN
        UPDATE public.staff_roles SET pay_type = 'fixed' WHERE role_name = 'Waiter';
        RAISE EXCEPTION 'Expected fixed-without-salary rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE public.staff_roles SET annual_salary = 1000 WHERE role_name = 'Waiter';
        RAISE EXCEPTION 'Expected hourly-with-salary rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;

    IF EXISTS (SELECT 1 FROM public.staff_roles WHERE role_name = 'Chef') THEN
        RAISE EXCEPTION 'Legacy Chef role name still present after the contract step';
    END IF;

    -- P6 contract: access-level consistency between users.role and the job role.
    IF (SELECT count(*) FROM pg_attribute WHERE attrelid = 'public.staff_roles'::regclass
        AND attname IN ('branch', 'access_level') AND attnotnull) <> 2 THEN
        RAISE EXCEPTION 'staff_roles.branch / access_level must be NOT NULL after the contract step';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_job_role_access_fk'
                   AND conrelid = 'public.users'::regclass AND contype = 'f') THEN
        RAISE EXCEPTION 'users_job_role_access_fk is missing';
    END IF;
    BEGIN
        INSERT INTO public.staff_roles(role_name, department, hourly_rate, standard_shift_hours, branch, access_level)
        VALUES ('Nullbranch', 'Kitchen', 1, 1, NULL, 'staff');
        RAISE EXCEPTION 'Expected NOT NULL branch rejection';
    EXCEPTION WHEN not_null_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.staff_roles(role_name, department, hourly_rate, standard_shift_hours, branch, access_level)
        VALUES ('Kitchen manager', 'Kitchen', 1, 1, 'Kitchen', 'manager');
        RAISE EXCEPTION 'Expected manager-outside-Management rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    SELECT id INTO role_id FROM public.staff_roles WHERE role_name = 'Waiter';
    BEGIN
        INSERT INTO public.users(full_name, email, password_hash, role, status, staff_role_id)
        VALUES ('P6 mismatch', 'p6-mismatch@example.invalid', 'not-a-login', 'manager', 'active', role_id);
        RAISE EXCEPTION 'Expected manager-with-Waiter rejection';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    INSERT INTO public.users(full_name, email, password_hash, role, status, staff_role_id)
    VALUES ('P6 waiter', 'p6-waiter@example.invalid', 'not-a-login', 'staff', 'active', role_id)
    RETURNING id INTO other_user;
    BEGIN
        UPDATE public.users SET role = 'manager' WHERE id = other_user;
        RAISE EXCEPTION 'Expected access escalation without a Management job role to fail';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    BEGIN
        UPDATE public.staff_roles SET access_level = 'supervisor' WHERE id = role_id;
        RAISE EXCEPTION 'Expected access_level change under linked users to fail';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    INSERT INTO public.staff_roles(role_name, department, hourly_rate, standard_shift_hours, branch, access_level)
    VALUES ('P6 temporary', 'Management', 1, 1, 'Management', 'manager') RETURNING id INTO role_id;
    UPDATE public.users SET staff_role_id = role_id, role = 'manager' WHERE id = other_user;
    DELETE FROM public.staff_roles WHERE id = role_id;
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = other_user AND staff_role_id IS NULL AND role = 'manager') THEN
        RAISE EXCEPTION 'Deleting a job role must clear staff_role_id only';
    END IF;
    DELETE FROM public.users WHERE id = other_user;

    -- Tables: RLS on, no client access, no policies.
    FOREACH n IN ARRAY ARRAY[1, 2] LOOP
        IF NOT (SELECT relrowsecurity FROM pg_class
                WHERE oid = (CASE n WHEN 1 THEN 'public.staff_profiles' ELSE 'public.staff_documents' END)::regclass)
           OR EXISTS (SELECT 1 FROM pg_policy WHERE polrelid =
                (CASE n WHEN 1 THEN 'public.staff_profiles' ELSE 'public.staff_documents' END)::regclass) THEN
            RAISE EXCEPTION 'RLS missing or unexpected policy on new table %', n;
        END IF;
    END LOOP;
    IF EXISTS (
        SELECT 1 FROM unnest(ARRAY['public.staff_profiles', 'public.staff_documents']) AS t(name)
        CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(name)
        CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
                           ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(name)
        WHERE has_table_privilege(r.name, t.name, p.name)
    ) THEN
        RAISE EXCEPTION 'Client role has access to a new staff table';
    END IF;
    IF NOT has_table_privilege('postgres', 'public.staff_profiles', 'SELECT')
       OR NOT has_table_privilege('postgres', 'public.staff_documents', 'INSERT') THEN
        RAISE EXCEPTION 'Server-side role lost access to new tables';
    END IF;

    -- Draft widening.
    INSERT INTO public.users(full_name, email, password_hash, role, status)
    VALUES ('Staff 81 replay', 'staff-81-replay@example.invalid', 'not-a-login', 'manager', 'active')
    RETURNING id INTO actor_id;
    INSERT INTO public.staff_chat_actions(id, actor_user_id, kind, state)
    VALUES (action_id, actor_id, 'register', 'draft');
    IF (SELECT expires_at - created_at FROM public.staff_chat_actions WHERE id = action_id)
       <> interval '30 minutes' THEN
        RAISE EXCEPTION 'Draft expiry default is not 30 minutes';
    END IF;
    UPDATE public.staff_chat_actions SET draft = jsonb_build_object(
        'given_name', 'Test', 'family_name', 'Person', 'date_of_birth', '2000-01-01',
        'passport_number', 'TEST000001', 'address_line1', '1 Fictitious Way',
        'city', 'Nowhere', 'postcode', 'ZZ1 1ZZ', 'country', 'GB', 'start_date', '2026-12-01',
        'salary_type', 'fixed', 'salary_amount', 30000, 'probation_months', 3,
        'email', 'x@example.invalid', 'staff_role_id', 1, 'application_role', 'staff')
    WHERE id = action_id;
    BEGIN
        UPDATE public.staff_chat_actions SET draft = '{"password":"x"}' WHERE id = action_id;
        RAISE EXCEPTION 'Expected unknown draft key rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    -- Boundary: the old 2048-byte check must be gone; 4096 is the limit.
    IF EXISTS (SELECT 1 FROM pg_constraint
               WHERE conrelid = 'public.staff_chat_actions'::regclass AND contype = 'c'
                 AND pg_get_constraintdef(oid) LIKE '%2048%') THEN
        RAISE EXCEPTION 'Old 2048-byte draft check still present';
    END IF;
    FOREACH n IN ARRAY ARRAY[2048, 2049, 3000, 4096] LOOP
        d := jsonb_build_object('address_line1', repeat('a', n - 21));
        IF octet_length(d::text) <> n THEN RAISE EXCEPTION 'Fixture size wrong for %', n; END IF;
        UPDATE public.staff_chat_actions SET draft = d WHERE id = action_id;
    END LOOP;
    FOREACH n IN ARRAY ARRAY[4097, 5000] LOOP
        d := jsonb_build_object('address_line1', repeat('a', n - 21));
        IF octet_length(d::text) <> n THEN RAISE EXCEPTION 'Fixture size wrong for %', n; END IF;
        BEGIN
            UPDATE public.staff_chat_actions SET draft = d WHERE id = action_id;
            RAISE EXCEPTION 'Expected rejection of a % byte draft', n;
        EXCEPTION WHEN check_violation THEN NULL; END;
    END LOOP;
    BEGIN
        UPDATE public.staff_chat_actions SET draft = jsonb_build_object('full_name', repeat('a', 4200))
        WHERE id = action_id;
        RAISE EXCEPTION 'Expected draft size rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;

    -- Profile constraints.
    SELECT id INTO role_id FROM public.staff_roles WHERE role_name = 'Owner';
    INSERT INTO public.staff_profiles(user_id, given_name, family_name, date_of_birth, passport_number,
        address_line1, city, postcode, start_date, salary_type, salary_amount, probation_months)
    VALUES (actor_id, 'Test', 'Person', '2000-01-01', 'TEST000001', '1 Fictitious Way',
        'Nowhere', 'ZZ1 1ZZ', '2026-12-01', 'fixed', 30000, 3);
    BEGIN
        UPDATE public.staff_profiles SET passport_number = 'bad' WHERE user_id = actor_id;
        RAISE EXCEPTION 'Expected passport format rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE public.staff_profiles SET salary_amount = 0 WHERE user_id = actor_id;
        RAISE EXCEPTION 'Expected salary rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE public.staff_profiles SET probation_months = 13 WHERE user_id = actor_id;
        RAISE EXCEPTION 'Expected probation rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        DELETE FROM public.users WHERE id = actor_id;
        RAISE EXCEPTION 'Expected ON DELETE RESTRICT';
    EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN NULL; END;

    -- Document constraints.
    INSERT INTO public.staff_documents(id, chat_action_id, doc_type, storage_key, content_type,
        size_bytes, sha256, original_filename, uploaded_by)
    VALUES (doc_a, action_id, 'passport', 'documents/' || doc_a, 'application/pdf',
        1000, repeat('a', 64), 'sample.pdf', actor_id);
    BEGIN
        INSERT INTO public.staff_documents(chat_action_id, doc_type, storage_key, content_type,
            size_bytes, sha256, original_filename)
        VALUES (action_id, 'passport', 'documents/81000000-0000-4000-8000-0000000000a2',
            'application/pdf', 1000, repeat('b', 64), 'again.pdf');
        RAISE EXCEPTION 'Expected one pending per draft and type';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        UPDATE public.staff_documents SET state = 'stored', user_id = NULL WHERE id = doc_a;
        RAISE EXCEPTION 'Expected stored-needs-user rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    UPDATE public.staff_documents SET state = 'stored', user_id = actor_id WHERE id = doc_a;
    BEGIN
        INSERT INTO public.staff_documents(user_id, doc_type, state, storage_key, content_type,
            size_bytes, sha256, original_filename)
        VALUES (actor_id, 'passport', 'stored', 'documents/81000000-0000-4000-8000-0000000000a3',
            'application/pdf', 1000, repeat('c', 64), 'second.pdf');
        RAISE EXCEPTION 'Expected one stored document per type';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        UPDATE public.staff_documents SET size_bytes = 4194305 WHERE id = doc_a;
        RAISE EXCEPTION 'Expected size limit rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE public.staff_documents SET content_type = 'text/html' WHERE id = doc_a;
        RAISE EXCEPTION 'Expected content-type rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        UPDATE public.staff_documents SET storage_key = 'documents/../x' WHERE id = doc_a;
        RAISE EXCEPTION 'Expected storage-key rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    UPDATE public.staff_documents SET state = 'superseded' WHERE id = doc_a;

    -- Deletions with pending documents must not fail the document check:
    -- deleting a chat action, or its actor user (cascade), keeps the metadata
    -- with chat_action_id NULL so the file can still be purged.
    INSERT INTO public.staff_chat_actions(id, actor_user_id, kind, state)
    VALUES (action_id, actor_id, 'register', 'draft')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.staff_documents(id, chat_action_id, doc_type, storage_key, content_type,
        size_bytes, sha256, original_filename)
    VALUES (doc_b, action_id, 'cv', 'documents/' || doc_b, 'application/pdf',
        1000, repeat('d', 64), 'cv.pdf');
    DELETE FROM public.staff_chat_actions WHERE id = action_id;
    IF NOT EXISTS (SELECT 1 FROM public.staff_documents
                   WHERE id = doc_b AND chat_action_id IS NULL AND state = 'pending') THEN
        RAISE EXCEPTION 'Pending document lost or changed when its chat action was deleted';
    END IF;
    INSERT INTO public.users(full_name, email, password_hash, role, status)
    VALUES ('Staff 81 actor2', 'staff-81-actor2@example.invalid', 'not-a-login', 'manager', 'active')
    RETURNING id INTO other_user;
    INSERT INTO public.staff_chat_actions(id, actor_user_id, kind, state)
    VALUES (other_action, other_user, 'register', 'draft');
    INSERT INTO public.staff_documents(id, chat_action_id, doc_type, storage_key, content_type,
        size_bytes, sha256, original_filename)
    VALUES (doc_c, other_action, 'cv', 'documents/' || doc_c, 'application/pdf',
        1000, repeat('e', 64), 'cv2.pdf');
    DELETE FROM public.users WHERE id = other_user;
    IF NOT EXISTS (SELECT 1 FROM public.staff_documents
                   WHERE id = doc_c AND chat_action_id IS NULL AND state = 'pending')
       OR EXISTS (SELECT 1 FROM public.staff_chat_actions WHERE id = other_action) THEN
        RAISE EXCEPTION 'User deletion did not cascade cleanly with a pending document';
    END IF;

    -- Contract-outstanding support: profile without a stored contract.
    IF (SELECT count(*) FROM public.staff_profiles p
        WHERE NOT EXISTS (SELECT 1 FROM public.staff_documents d
            WHERE d.user_id = p.user_id AND d.doc_type = 'employment_contract'
              AND d.state = 'stored')) < 1 THEN
        RAISE EXCEPTION 'Contract-outstanding query did not flag the fixture';
    END IF;
END $$;

-- Storage bucket (live Supabase only; skipped on plain PostgreSQL).
DO $$
BEGIN
    IF to_regclass('storage.buckets') IS NULL THEN
        RAISE NOTICE 'storage schema absent: bucket check SKIPPED (verify at live apply)';
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'staff-documents'
                   AND public = false AND file_size_limit = 4194304
                   AND allowed_mime_types @> ARRAY['application/pdf', 'image/jpeg', 'image/png']
                   AND cardinality(allowed_mime_types) = 3) THEN
        RAISE EXCEPTION 'staff-documents bucket missing or misconfigured';
    END IF;
    -- No policy may mention the bucket; broad policies must be reviewed by hand.
    IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage'
               AND tablename = 'objects'
               AND (coalesce(qual, '') || coalesce(with_check, '')) LIKE '%staff-documents%') THEN
        RAISE EXCEPTION 'A storage.objects policy references staff-documents';
    END IF;
END $$;
ROLLBACK;

-- Read-only reports (informational; committed state only).
SELECT count(*) AS overdue_document_retention
FROM public.staff_documents WHERE retention_until < current_date AND state <> 'deleted';
SELECT count(*) AS orphan_pending_documents
FROM public.staff_documents d
WHERE d.state = 'pending'
  AND NOT EXISTS (SELECT 1 FROM public.staff_chat_actions a
                  WHERE a.id = d.chat_action_id AND a.state IN ('draft', 'review'));
SELECT count(*) AS accounts_without_profile
FROM public.users u WHERE NOT EXISTS (SELECT 1 FROM public.staff_profiles p WHERE p.user_id = u.id);
-- Contract reports (P6): each should be 0 after Management completes the accounts.
SELECT count(*) AS manager_accounts_without_management_role
FROM public.users u WHERE u.role = 'manager' AND NOT EXISTS (
    SELECT 1 FROM public.staff_roles r WHERE r.id = u.staff_role_id AND r.branch = 'Management');
SELECT count(*) AS staff_accounts_without_job_role
FROM public.users u WHERE u.staff_role_id IS NULL AND u.role <> 'manager';
SELECT count(*) AS role_access_mismatches
FROM public.users u JOIN public.staff_roles r ON r.id = u.staff_role_id WHERE r.access_level <> u.role;

-- Pre-apply inventory for 20261201120000 (read-only; run on the target BEFORE
-- applying the contract migration, after P1). Shows what the migration will do.
-- (a) users by access level and current job role (NULL = none).
SELECT u.role, u.staff_role_id, r.role_name, count(*) AS accounts
FROM public.users u LEFT JOIN public.staff_roles r ON r.id = u.staff_role_id
GROUP BY u.role, u.staff_role_id, r.role_name ORDER BY u.role, u.staff_role_id NULLS FIRST;
-- (b) accounts the migration will remap (manager outside the Management branch;
--     supervisor without a job role).
SELECT u.id, u.role, u.staff_role_id AS current_role_id
FROM public.users u
WHERE (u.role = 'manager' AND NOT EXISTS (
          SELECT 1 FROM public.staff_roles r WHERE r.id = u.staff_role_id AND r.branch = 'Management'))
   OR (u.role = 'supervisor' AND u.staff_role_id IS NULL)
ORDER BY u.id;
-- (c) accounts that stay unmapped (staff with no job role): Management assigns them.
SELECT u.id, u.role FROM public.users u
WHERE u.role = 'staff' AND u.staff_role_id IS NULL ORDER BY u.id;
-- (d) accounts that would abort the migration (non-manager, job role disagrees
--     with access level): must be empty, otherwise a PM decision is needed.
SELECT u.id, u.role, r.role_name, r.access_level
FROM public.users u JOIN public.staff_roles r ON r.id = u.staff_role_id
WHERE u.role <> 'manager' AND u.role <> r.access_level ORDER BY u.id;
