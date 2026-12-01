-- #84 P1 (additive only): assigned shifts used to compute demonstration payslips.
-- Creates one new table. No existing table, column, constraint, policy or role
-- is changed. Payslips themselves are not stored; they are computed from these
-- rows by a later package.
--
-- Design notes:
--   * Overnight shifts are NOT supported: CHECK (end_time > start_time) rejects
--     a shift that ends at or before its start. A shift that crosses midnight
--     must be entered as two rows (one per calendar day).
--   * hours is stored (numeric(4,2)) and a CHECK keeps it equal to the length
--     of end_time - start_time rounded to 2 decimals, and within (0, 16].
--   * user_id and staff_role_id are RESTRICT so shift history cannot silently
--     vanish with a user or job role; created_by tolerates actor deletion.
--   * Server-only like the other #81 tables: RLS on, no policy, no client grants.
--
-- Lock and recovery notes: CREATE TABLE/INDEX on a new empty table takes no
-- meaningful lock on live data; FK creation takes a brief SHARE ROW EXCLUSIVE
-- lock on users and staff_roles (both tiny). One transaction: a failure leaves
-- nothing applied.
--
-- ROLLBACK (manual; destroys all shift rows, so only while they may be lost):
--   BEGIN;
--   DROP TABLE public.staff_shifts;   -- also drops its indexes and constraints
--   COMMIT;
BEGIN;

CREATE TABLE public.staff_shifts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    staff_role_id bigint NOT NULL REFERENCES public.staff_roles(id) ON DELETE RESTRICT,
    shift_date date NOT NULL,
    start_time time NOT NULL,
    end_time time NOT NULL,
    hours numeric(4, 2) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by bigint REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT staff_shifts_no_overnight_84 CHECK (end_time > start_time),
    CONSTRAINT staff_shifts_hours_range_84 CHECK (hours > 0 AND hours <= 16),
    CONSTRAINT staff_shifts_hours_match_84 CHECK (
        hours = round((extract(epoch FROM (end_time - start_time)) / 3600.0)::numeric, 2)),
    CONSTRAINT staff_shifts_user_date_start_uq_84 UNIQUE (user_id, shift_date, start_time)
);
CREATE INDEX staff_shifts_user_date_idx_84 ON public.staff_shifts (user_id, shift_date);

ALTER TABLE public.staff_shifts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.staff_shifts FROM PUBLIC, anon, authenticated;

COMMIT;
