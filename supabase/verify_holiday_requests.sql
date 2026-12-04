-- #88 P1 verification. Disposable replay database only (fixtures roll back).
-- Run after 20261204120000_holiday_requests_88.sql.
BEGIN;
DO $$
DECLARE
    uid bigint;
    actor bigint;
    other bigint;
    rid bigint;
BEGIN
    IF to_regclass('public.holiday_requests') IS NULL THEN
        RAISE EXCEPTION 'holiday_requests is missing';
    END IF;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.holiday_requests'::regclass)
       OR EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.holiday_requests'::regclass) THEN
        RAISE EXCEPTION 'holiday_requests must have RLS on and no policy';
    END IF;
    IF EXISTS (
        SELECT 1 FROM (VALUES ('anon'), ('authenticated')) AS r(name)
        CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'),
                           ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(name)
        WHERE has_table_privilege(r.name, 'public.holiday_requests', p.name)
    ) OR has_sequence_privilege('anon', pg_get_serial_sequence('public.holiday_requests', 'id'), 'USAGE')
      OR has_sequence_privilege('authenticated', pg_get_serial_sequence('public.holiday_requests', 'id'), 'USAGE') THEN
        RAISE EXCEPTION 'Client role has access to holiday_requests';
    END IF;
    IF NOT has_table_privilege('postgres', 'public.holiday_requests', 'INSERT') THEN
        RAISE EXCEPTION 'Server-side role lost access to holiday_requests';
    END IF;
    -- Foreign keys: user_id RESTRICT(r), decided_by SET NULL(n).
    IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.holiday_requests'::regclass
        AND contype = 'f' AND confrelid = 'public.users'::regclass AND (
            (conkey = ARRAY[2]::smallint[] AND confdeltype = 'r')
         OR (conkey = ARRAY[11]::smallint[] AND confdeltype = 'n'))) <> 2 THEN
        RAISE EXCEPTION 'holiday_requests foreign keys or delete actions are wrong';
    END IF;
    IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.holiday_requests'::regclass
        AND contype = 'c' AND conname LIKE 'holiday_requests\_%\_88') <> 9 THEN
        RAISE EXCEPTION 'Expected 9 holiday_requests check constraints';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.holiday_requests'::regclass
                   AND contype = 'x' AND conname = 'holiday_requests_no_overlap_88'
                   AND pg_get_constraintdef(oid) LIKE '%gist%'
                   AND pg_get_constraintdef(oid) LIKE '%pending%'
                   AND pg_get_constraintdef(oid) LIKE '%approved%') THEN
        RAISE EXCEPTION 'Overlap exclusion constraint is missing';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'btree_gist') THEN
        RAISE EXCEPTION 'btree_gist must not be required or installed by this package';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'holiday_requests'
                   AND indexdef LIKE '%(user_id, start_date)%')
       OR NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'holiday_requests'
                   AND indexdef LIKE '%(status, start_date)%') THEN
        RAISE EXCEPTION 'Indexes on (user_id, start_date) or (status, start_date) are missing';
    END IF;

    -- in_app_notifications event_type CHECK: three types allowed, unknown rejected.
    IF (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.in_app_notifications'::regclass
        AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%event_type%') <> 1 THEN
        RAISE EXCEPTION 'Expected exactly one event_type check on in_app_notifications';
    END IF;

    -- Fixtures.
    INSERT INTO public.users(full_name, email, password_hash, role, status)
    VALUES ('Holiday 88 replay', 'holiday-88-replay@example.invalid', 'not-a-login', 'staff', 'active')
    RETURNING id INTO uid;
    INSERT INTO public.users(full_name, email, password_hash, role, status)
    VALUES ('Holiday 88 actor', 'holiday-88-actor@example.invalid', 'not-a-login', 'manager', 'active')
    RETURNING id INTO actor;

    -- Notification types (rolled back with the rest).
    INSERT INTO public.in_app_notifications(recipient_id, event_type, source_id, dedupe_key, title, body)
    SELECT uid, t, 1, 'verify88:' || t, 'Title', 'Body'
    FROM unnest(ARRAY['report_saved', 'holiday_requested', 'holiday_decided']) AS t;
    BEGIN
        INSERT INTO public.in_app_notifications(recipient_id, event_type, source_id, dedupe_key, title, body)
        VALUES (uid, 'holiday_bogus', 1, 'verify88:bogus', 'Title', 'Body');
        RAISE EXCEPTION 'Expected unknown notification event_type rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;

    -- Valid rows in each status, plus defaults.
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, note)
    VALUES (uid, '2026-12-14', '2026-12-18', 5.0, 'Winter break') RETURNING id INTO rid;
    IF (SELECT status FROM public.holiday_requests WHERE id = rid) <> 'pending'
       OR (SELECT start_half_day OR end_half_day FROM public.holiday_requests WHERE id = rid)
       OR (SELECT created_at FROM public.holiday_requests WHERE id = rid) IS NULL THEN
        RAISE EXCEPTION 'Unexpected column defaults';
    END IF;
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, start_half_day, end_half_day, days,
                                        status, decided_by, decided_at)
    VALUES (uid, '2027-01-04', '2027-01-06', true, true, 2.0, 'approved', actor, now());
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, status, decision_reason, decided_at)
    VALUES (uid, '2027-02-01', '2027-02-01', 1.0, 'rejected', 'Short staffed', now());
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, start_half_day, days)
    VALUES (uid, '2027-03-01', '2027-03-01', true, 0.5);           -- single day, one half flag
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, status)
    VALUES (uid, '2027-04-01', '2027-04-02', 2.0, 'cancelled');
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, note)
    VALUES (uid, '2027-05-03', '2027-06-30', 25.0, repeat('x', 500));  -- boundary: 25 days, 500 chars

    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
        VALUES (uid, '2027-07-05', '2027-07-01', 1.0);
        RAISE EXCEPTION 'Expected end-before-start rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, status)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, 'bogus');
        RAISE EXCEPTION 'Expected unknown status rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
        VALUES (uid, '2027-07-01', '2027-07-02', 0);
        RAISE EXCEPTION 'Expected zero days rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
        VALUES (uid, '2027-07-01', '2027-07-02', 1.3);
        RAISE EXCEPTION 'Expected non-half-day multiple rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
        VALUES (uid, '2027-07-01', '2027-09-30', 25.5);
        RAISE EXCEPTION 'Expected over-25-day rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
        VALUES (uid, '2027-07-01', '2027-07-02', NULL);
        RAISE EXCEPTION 'Expected NULL days rejection';
    EXCEPTION WHEN not_null_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, start_half_day, end_half_day, days)
        VALUES (uid, '2027-07-01', '2027-07-01', true, true, 0.5);
        RAISE EXCEPTION 'Expected single-day double half-day rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, note)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, repeat('x', 501));
        RAISE EXCEPTION 'Expected over-long note rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, status, decision_reason, decided_at)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, 'rejected', repeat('x', 501), now());
        RAISE EXCEPTION 'Expected over-long decision reason rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, status, decided_at)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, 'rejected', now());
        RAISE EXCEPTION 'Expected rejected-without-reason rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, status, decision_reason, decided_at)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, 'rejected', '   ', now());
        RAISE EXCEPTION 'Expected blank-reason rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, status, decision_reason)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, 'rejected', 'No cover');
        RAISE EXCEPTION 'Expected rejected-without-decided_at rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, status)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, 'approved');
        RAISE EXCEPTION 'Expected approved-without-decided_at rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, decided_at)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, now());
        RAISE EXCEPTION 'Expected pending-with-decided_at rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, decided_by)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, actor);
        RAISE EXCEPTION 'Expected pending-with-decided_by rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days, decision_reason)
        VALUES (uid, '2027-07-01', '2027-07-02', 2.0, 'early reason');
        RAISE EXCEPTION 'Expected pending-with-reason rejection';
    EXCEPTION WHEN check_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
        VALUES (-1, '2027-07-01', '2027-07-02', 2.0);
        RAISE EXCEPTION 'Expected unknown user rejection';
    EXCEPTION WHEN foreign_key_violation THEN NULL; END;
    BEGIN
        DELETE FROM public.users WHERE id = uid;
        RAISE EXCEPTION 'Expected user ON DELETE RESTRICT';
    EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN NULL; END;

    -- decided_by is cleared when the deciding manager is deleted.
    DELETE FROM public.users WHERE id = actor;
    IF EXISTS (SELECT 1 FROM public.holiday_requests WHERE user_id = uid AND decided_by IS NOT NULL) THEN
        RAISE EXCEPTION 'decided_by must be set NULL when the actor is deleted';
    END IF;
    IF (SELECT count(*) FROM public.holiday_requests WHERE user_id = uid) <> 6 THEN
        RAISE EXCEPTION 'Unexpected fixture request count';
    END IF;
    -- Overlap: pending/approved ranges of one user may not overlap; cancelled
    -- (and rejected) rows are ignored; other users are unaffected.
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
        VALUES (uid, '2026-12-18', '2026-12-22', 3.0);   -- touches pending 12-14..12-18
        RAISE EXCEPTION 'Expected overlap with pending row rejection';
    EXCEPTION WHEN exclusion_violation THEN NULL; END;
    BEGIN
        INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
        VALUES (uid, '2027-01-05', '2027-01-05', 1.0);   -- inside approved 01-04..01-06
        RAISE EXCEPTION 'Expected overlap with approved row rejection';
    EXCEPTION WHEN exclusion_violation THEN NULL; END;
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
    VALUES (uid, '2027-04-01', '2027-04-02', 2.0);       -- same dates as cancelled row: accepted
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
    VALUES (uid, '2027-02-01', '2027-02-01', 1.0);       -- same date as rejected row: accepted
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
    VALUES (uid, '2026-12-19', '2026-12-19', 1.0);       -- adjacent, no overlap: accepted
    INSERT INTO public.users(full_name, email, password_hash, role, status)
    VALUES ('Holiday 88 other', 'holiday-88-other@example.invalid', 'not-a-login', 'staff', 'active')
    RETURNING id INTO other;
    INSERT INTO public.holiday_requests(user_id, start_date, end_date, days)
    VALUES (other, '2026-12-14', '2026-12-18', 5.0);     -- different user, same dates: accepted
    IF (SELECT count(*) FROM public.holiday_requests WHERE user_id = uid) <> 9 THEN
        RAISE EXCEPTION 'Unexpected request count after overlap checks';
    END IF;
END $$;
ROLLBACK;
