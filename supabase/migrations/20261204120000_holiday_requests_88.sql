-- #88 P1: employee holiday requests and their decisions.
-- Creates one new table, plus ONE NON-ADDITIVE change: the event_type CHECK on
-- public.in_app_notifications is replaced so it also allows 'holiday_requested'
-- and 'holiday_decided' (it allowed only 'report_saved'; the P2 server inserts
-- the new types). Everything else is additive: no other existing table, column,
-- constraint, policy, role or extension is changed or created.
--
-- Design notes:
--   * days is stored (numeric(4,1)) and CHECKed to be > 0, a multiple of 0.5 and
--     at most 25. The server (P2) computes it from working days and half days;
--     the database does not recompute it, so it cannot verify days against the
--     dates.
--   * start_half_day / end_half_day mark a half day at either end of the range.
--     A single-day request (start_date = end_date) cannot set both flags.
--   * status is pending, approved, rejected or cancelled. rejected needs a
--     non-blank decision_reason; approved and rejected need decided_at; pending
--     carries no decision fields. cancelled places no constraint on decision
--     fields (a requester may cancel a pending or an approved request).
--   * Overlap is enforced in the database: an exclusion constraint forbids two
--     pending or approved requests of the same user with overlapping inclusive
--     date ranges. It needs no extension: user_id is mapped to a single-point
--     int8range so the gist operator class for ranges can compare it with &&
--     (btree_gist is not required). Rejected and cancelled rows are ignored.
--   * Server-only rules (P2), deliberately not CHECKed: dates not in the past at
--     creation (a CHECK would fail on later updates of old rows), and the
--     25-day yearly allowance (depends on staff_profiles.start_date and other
--     rows). P2 must serialize per user (for example a per-user advisory lock or
--     SELECT ... FOR UPDATE on the user row) when it checks the allowance, so
--     concurrent requests cannot together exceed it.
--   * user_id is RESTRICT so holiday history cannot silently vanish with a
--     user; decided_by tolerates deciding-manager deletion (SET NULL).
--   * Server-only like the other #81/#84 tables: RLS on, no policy, no client
--     grants.
--
-- Lock and recovery notes: CREATE TABLE/INDEX on a new empty table takes no
-- meaningful lock on live data; FK creation takes a brief SHARE ROW EXCLUSIVE
-- lock on users (small). The notifications change takes ACCESS EXCLUSIVE on
-- in_app_notifications for the DROP and for the ADD (which validates existing
-- rows with one scan); the table is small (90-day expiry), so the lock is brief,
-- but notification reads/writes wait meanwhile. One transaction: a failure
-- leaves nothing applied.
--
-- ROLLBACK (manual; destroys all holiday request rows, so only while they may
-- be lost). Delete holiday notifications first, otherwise restoring the old
-- CHECK fails on them:
--   BEGIN;
--   DROP TABLE public.holiday_requests;   -- also drops its indexes and constraints
--   DELETE FROM public.in_app_notifications
--       WHERE event_type IN ('holiday_requested', 'holiday_decided');
--   ALTER TABLE public.in_app_notifications
--       DROP CONSTRAINT in_app_notifications_event_type_check;
--   ALTER TABLE public.in_app_notifications
--       ADD CONSTRAINT in_app_notifications_event_type_check
--       CHECK (event_type IN ('report_saved'));
--   COMMIT;
BEGIN;

-- Auto-generated name of the inline column CHECK from 20261030104654.
ALTER TABLE public.in_app_notifications
    DROP CONSTRAINT in_app_notifications_event_type_check;
ALTER TABLE public.in_app_notifications
    ADD CONSTRAINT in_app_notifications_event_type_check
    CHECK (event_type IN ('report_saved', 'holiday_requested', 'holiday_decided'));

CREATE TABLE public.holiday_requests (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    start_date date NOT NULL,
    end_date date NOT NULL,
    start_half_day boolean NOT NULL DEFAULT false,
    end_half_day boolean NOT NULL DEFAULT false,
    days numeric(4, 1) NOT NULL,
    note text,
    status text NOT NULL DEFAULT 'pending',
    decision_reason text,
    decided_by bigint REFERENCES public.users(id) ON DELETE SET NULL,
    decided_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT holiday_requests_date_order_88 CHECK (end_date >= start_date),
    CONSTRAINT holiday_requests_status_88
        CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
    CONSTRAINT holiday_requests_days_88
        CHECK (days > 0 AND days <= 25 AND days * 2 = trunc(days * 2)),
    CONSTRAINT holiday_requests_single_day_half_88
        CHECK (start_date <> end_date OR NOT (start_half_day AND end_half_day)),
    CONSTRAINT holiday_requests_note_len_88 CHECK (note IS NULL OR char_length(note) <= 500),
    CONSTRAINT holiday_requests_reason_len_88
        CHECK (decision_reason IS NULL OR char_length(decision_reason) <= 500),
    CONSTRAINT holiday_requests_rejected_reason_88
        CHECK (status <> 'rejected' OR (decision_reason IS NOT NULL AND btrim(decision_reason) <> '')),
    CONSTRAINT holiday_requests_decided_at_88
        CHECK (status NOT IN ('approved', 'rejected') OR decided_at IS NOT NULL),
    CONSTRAINT holiday_requests_pending_clean_88
        CHECK (status <> 'pending'
               OR (decision_reason IS NULL AND decided_by IS NULL AND decided_at IS NULL)),
    CONSTRAINT holiday_requests_no_overlap_88
        EXCLUDE USING gist (
            int8range(user_id, user_id, '[]') WITH &&,
            daterange(start_date, end_date, '[]') WITH &&
        ) WHERE (status IN ('pending', 'approved'))
);
CREATE INDEX holiday_requests_user_start_idx_88 ON public.holiday_requests (user_id, start_date);
CREATE INDEX holiday_requests_status_start_idx_88 ON public.holiday_requests (status, start_date);

ALTER TABLE public.holiday_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.holiday_requests FROM PUBLIC, anon, authenticated;

COMMIT;
