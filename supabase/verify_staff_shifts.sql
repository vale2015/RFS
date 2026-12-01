-- #84 P1 verification. Disposable replay database only (fixtures roll back).
-- Run after 20261202120000_staff_shifts_84.sql.
BEGIN;
DO $$
DECLARE
    uid bigint;
    rid bigint;
    sid bigint;
BEGIN
    IF to_regclass('public.staff_shifts') IS NULL THEN
        RAISE EXCEPTION 'staff_shifts is missing';
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.staff_shifts'::regclass)
       OR EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.staff_shifts'::regclass) THEN
        RAISE EXCEPTION 'staff_shifts must have RLS on and no policy';
    END IF;
    IF EXISTS (
        SELECT 1 FROM (VALUES ('anon'), ('authenticated')) AS r(name)
        CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
                           ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(name)
        WHERE has_table_privilege(r.name, 'public.staff_shifts', p.name)
    ) OR has_sequence_privilege('anon', pg_get_serial_sequence('public.staff_shifts', 'id'), 'USAGE')
      OR has_sequence_privilege('authenticated', pg_get_serial_sequence('public.staff_shifts', 'id'), 'USAGE') THEN
        RAISE EXCEPTION 'Client role has access to staff_shifts';
    END IF;
    IF NOT has_table_privilege('postgres', 'public.staff_shifts', 'INSERT') THEN
        RAISE EXCEPTION 'Server-side role lost access to staff_shifts';
    END IF;
    -- Foreign keys and delete actions: user RESTRICT(r), role RESTRICT(r), created_by SET NULL(n).
    IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.staff_shifts'::regclass
        AND contype = 'f' AND (
            (confrelid = 'public.users'::regclass AND conkey = ARRAY[2]::smallint[] AND confdeltype = 'r')
         OR (confrelid = 'public.staff_roles'::regclass AND confdeltype = 'r')
         OR (confrelid = 'public.users'::regclass AND confdeltype = 'n'))) <> 3 THEN
        RAISE EXCEPTION 'staff_shifts foreign keys or delete actions are wrong';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'staff_shifts'
                   AND indexdef LIKE '%(user_id, shift_date)%' AND indexdef NOT LIKE '%UNIQUE%') THEN
        RAISE EXCEPTION 'Index on (user_id, shift_date) is missing';
    END IF;

    -- Fixtures.
    INSERT INTO public.users(full_name, email, password_hash, role, status)
    VALUES ('Shift 84 replay', 'shift-84-replay@example.invalid', 'not-a-login', 'staff', 'active')
    RETURNING id INTO uid;
    INSERT INTO public.staff_roles(role_name, department, hourly_rate, standard_shift_hours, branch, area, access_level)
    VALUES ('Shift84 fixture', 'Kitchen', 10, 8, 'Kitchen', NULL, 'staff') RETURNING id INTO rid;

    INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
    VALUES (uid, rid, '2026-12-01', '09:00', '17:30', 8.50) RETURNING id INTO sid;
    INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
    VALUES (uid, rid, '2026-12-01', '18:00', '18:20', 0.33);   -- rounds to 2 decimals
    INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
    VALUES (uid, rid, '2026-12-02', '06:00', '22:00', 16.00);  -- exactly the 16 hour limit

    BEGIN
        INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
        VALUES (uid, rid, '2026-12-01', '09:00', '12:00', 3.00);
        RAISE EXCEPTION 'Expected duplicate (user, date, start) rejection';
    EXCEPTION WHEN unique_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
        VALUES (uid, rid, '2026-12-03', '22:00', '06:00', 8.00);
        RAISE EXCEPTION 'Expected overnight shift rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
        VALUES (uid, rid, '2026-12-03', '09:00', '09:00', 0.00);
        RAISE EXCEPTION 'Expected zero-length shift rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
        VALUES (uid, rid, '2026-12-03', '09:00', '17:00', 7.00);
        RAISE EXCEPTION 'Expected hours/time mismatch rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
        VALUES (uid, rid, '2026-12-03', '05:00', '22:30', 17.50);
        RAISE EXCEPTION 'Expected over-16-hour rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
        VALUES (uid, rid, '2026-12-03', '09:00', '10:00', NULL);
        RAISE EXCEPTION 'Expected NULL hours rejection';
    EXCEPTION WHEN not_null_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.staff_shifts(user_id, staff_role_id, shift_date, start_time, end_time, hours)
        VALUES (-1, rid, '2026-12-03', '09:00', '10:00', 1.00);
        RAISE EXCEPTION 'Expected unknown user rejection';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    BEGIN
        DELETE FROM public.users WHERE id = uid;
        RAISE EXCEPTION 'Expected user ON DELETE RESTRICT';
    EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN NULL; END;
    BEGIN
        DELETE FROM public.staff_roles WHERE id = rid;
        RAISE EXCEPTION 'Expected staff role ON DELETE RESTRICT';
    EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN NULL; END;

    -- created_by is cleared when the actor account is deleted.
    DECLARE actor bigint;
    BEGIN
        INSERT INTO public.users(full_name, email, password_hash, role, status)
        VALUES ('Shift 84 actor', 'shift-84-actor@example.invalid', 'not-a-login', 'manager', 'active')
        RETURNING id INTO actor;
        UPDATE public.staff_shifts SET created_by = actor WHERE id = sid;
        DELETE FROM public.users WHERE id = actor;
        IF (SELECT created_by FROM public.staff_shifts WHERE id = sid) IS NOT NULL THEN
            RAISE EXCEPTION 'created_by must be set NULL when the actor is deleted';
        END IF;
    END;
    IF (SELECT count(*) FROM public.staff_shifts WHERE user_id = uid) <> 3 THEN
        RAISE EXCEPTION 'Unexpected fixture shift count';
    END IF;
END $$;
ROLLBACK;
