-- #84 demonstration shifts (made-up data, PM-approved 1 December 2026).
-- Writes about 5 shifts a week from 1 September to 30 November 2026 only for
-- accounts whose email ends in @example.com or @example.invalid and that have
-- a staff profile with a pay amount. Times are whole minutes, never 24:00.
-- Idempotent: rerunning inserts nothing new (unique user/date/start).
BEGIN;
SET LOCAL lock_timeout = '5s';

WITH demo_users AS (
    SELECT u.id AS user_id, u.staff_role_id
    FROM public.users u
    JOIN public.staff_profiles p ON p.user_id = u.id
    WHERE (lower(u.email) LIKE '%@example.com' OR lower(u.email) LIKE '%@example.invalid')
      AND u.staff_role_id IS NOT NULL
      AND p.salary_amount IS NOT NULL
),
days AS (
    SELECT d::date AS shift_date
    FROM generate_series(date '2026-09-01', date '2026-11-30', interval '1 day') AS d
),
patterns (slot, start_time, end_time) AS (
    VALUES (0, time '09:00', time '17:00'),
           (1, time '12:00', time '19:30'),
           (2, time '16:00', time '23:00')
),
planned AS (
    SELECT du.user_id, du.staff_role_id, dy.shift_date,
           ((du.user_id + extract(doy FROM dy.shift_date)::int) % 3) AS slot
    FROM demo_users du
    CROSS JOIN days dy
    -- two rest days a week, staggered per person
    WHERE ((extract(dow FROM dy.shift_date)::int + du.user_id::int) % 7) NOT IN (0, 1)
)
INSERT INTO public.staff_shifts (user_id, staff_role_id, shift_date, start_time, end_time, hours, created_by)
SELECT pl.user_id, pl.staff_role_id, pl.shift_date, pt.start_time, pt.end_time,
       round((extract(epoch FROM (pt.end_time - pt.start_time)) / 3600.0)::numeric, 2),
       NULL
FROM planned pl
JOIN patterns pt ON pt.slot = pl.slot
ON CONFLICT (user_id, shift_date, start_time) DO NOTHING;

COMMIT;
