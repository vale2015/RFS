"""#88 P2: holiday requests, allowance, decisions, audit and notifications.

Synthetic example.invalid data and an in-memory SQL stand-in; no database.
"""
import json
from datetime import date, datetime, timezone
from decimal import Decimal
from fractions import Fraction

import pytest
from sqlalchemy.exc import IntegrityError

from app import create_app
from app.services import holiday_service as hs
from app.services import permission_service as ps
from app.services import staff_audit_events as events
from app.services.staff_validation_service import StaffValidationError

TODAY = date(2026, 3, 2)  # a Monday
NOW = datetime(2026, 3, 2, 9, 0, tzinfo=timezone.utc)
TOKENS = {"manager": {"id": 1, "role": "manager"}, "manager2": {"id": 2, "role": "manager"},
          "supervisor": {"id": 8, "role": "supervisor"}, "staff": {"id": 9, "role": "staff"},
          "other": {"id": 5, "role": "staff"}}
COLS = ("id", "user_id", "start_date", "end_date", "start_half_day", "end_half_day", "days", "note", "status",
        "decision_reason", "decided_by", "decided_at", "created_at")


class Result:
    def __init__(self, rows=()):
        self.rows = list(rows)

    def mappings(self):
        return self

    def first(self):
        return self.rows[0] if self.rows else None

    def all(self):
        return self.rows


class OverlapOrig(Exception):
    pgcode = "23P01"


class State:
    def __init__(self):
        self.users = {1: ("manager", "active", "Olive Owner"), 2: ("manager", "active", "Mo Manager"),
                      3: ("manager", "suspended", "Gone Manager"), 8: ("supervisor", "active", "Sid Super"),
                      9: ("staff", "active", "Wendy Waiter"), 5: ("staff", "active", "Pat Pizza")}
        # employed on 1 Jan 2025 (full year), 1 Jul 2026 (6 months in 2026), none recorded
        self.start_dates = {9: date(2025, 1, 1), 8: date(2026, 7, 1), 1: date(2025, 1, 1), 5: date(2025, 1, 1)}
        self.rows, self.next_id = [], 1
        self.audit, self.notes, self.locks = [], [], []
        self.commits = self.rollbacks = 0

    def add(self, user, start, end, days, status="pending", **extra):
        row = {"id": self.next_id, "user_id": user, "start_date": start, "end_date": end, "start_half_day": False,
               "end_half_day": False, "days": Decimal(str(days)), "note": None, "status": status,
               "decision_reason": None, "decided_by": None, "decided_at": None, "created_at": NOW}
        row.update(extra)
        self.next_id += 1
        self.rows.append(row)
        return row


class FakeDB:
    def __init__(self, state):
        self.s = state

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def commit(self):
        self.s.commits += 1

    def rollback(self):
        self.s.rollbacks += 1

    def _find(self, rid):
        return next((r for r in self.s.rows if r["id"] == rid), None)

    def execute(self, query, params=None):
        sql, p, s = " ".join(str(query).split()), params or {}, self.s
        if "SELECT id,role,status FROM public.users WHERE id=:id FOR SHARE" in sql:
            u = s.users.get(p["id"])
            return Result([{"id": p["id"], "role": u[0], "status": u[1]}] if u else [])
        if sql.startswith("SELECT pg_advisory_xact_lock"):
            s.locks.append(p["key"])
            return Result()
        if sql.startswith("SELECT start_date FROM public.staff_profiles"):
            d = s.start_dates.get(p["id"])
            return Result([{"start_date": d}] if d else [])
        if sql.startswith("SELECT id,status,end_date,days FROM public.holiday_requests"):
            rows = sorted((r for r in s.rows if r["user_id"] == p["id"] and r["status"] in ("pending", "approved")
                           and p["first"] <= r["start_date"] <= p["last"] and r["id"] != p["exclude"]),
                          key=lambda r: (r["end_date"], r["id"]))
            return Result([dict(r) for r in rows])
        if sql.startswith("INSERT INTO public.holiday_requests"):
            for r in s.rows:
                if (r["user_id"] == p["user_id"] and r["status"] in ("pending", "approved")
                        and r["start_date"] <= p["end"] and p["start"] <= r["end_date"]):
                    raise IntegrityError("INSERT", {}, OverlapOrig("holiday_requests_no_overlap_88"))
            row = s.add(p["user_id"], p["start"], p["end"], p["days"], start_half_day=p["start_half"],
                        end_half_day=p["end_half"], note=p["note"])
            return Result([dict(row)])
        if sql.startswith("INSERT INTO public.staff_account_audit"):
            s.audit.append({"actor": p["actor"], "target": p["target"], "action": p["action"], "metadata": json.loads(p["metadata"])})
            return Result()
        if sql.startswith("SELECT full_name FROM public.users"):
            return Result([{"full_name": s.users[p["id"]][2]}])
        if "event_type, source_id, dedupe_key, title, body) SELECT m.id" in sql:
            for uid, u in sorted(s.users.items()):
                if u[0] == "manager" and u[1] == "active" and uid != p["requester_id"]:
                    key = p["key_prefix"] + str(uid)
                    if all(n["dedupe_key"] != key for n in s.notes):
                        s.notes.append({"recipient": uid, "event": "holiday_requested", "source": p["request_id"],
                                        "dedupe_key": key, "title": "New holiday request", "body": p["body"]})
            return Result()
        if "'holiday_decided'" in sql:
            assert len(p["title"]) <= 120 and len(p["body"]) <= 500
            s.notes.append({"recipient": p["recipient_id"], "event": "holiday_decided", "source": p["request_id"],
                            "dedupe_key": p["dedupe_key"], "title": p["title"], "body": p["body"]})
            return Result()
        if "FROM public.holiday_requests WHERE id=:id AND user_id=:user_id FOR UPDATE" in sql:
            r = self._find(p["id"])
            return Result([dict(r)] if r and r["user_id"] == p["user_id"] else [])
        if sql.startswith("UPDATE public.holiday_requests SET status='cancelled'"):
            r = self._find(p["id"])
            if r and r["user_id"] == p["user_id"] and r["status"] == "pending":
                r["status"] = "cancelled"
                return Result([dict(r)])
            return Result()
        if sql.startswith("SELECT user_id FROM public.holiday_requests WHERE id=:id"):
            r = self._find(p["id"])
            return Result([{"user_id": r["user_id"]}] if r else [])
        if "FROM public.holiday_requests WHERE id=:id FOR UPDATE" in sql:
            r = self._find(p["id"])
            return Result([dict(r)] if r else [])
        if sql.startswith("UPDATE public.holiday_requests SET status=:status"):
            r = self._find(p["id"])
            if r and r["status"] == "pending":
                r.update(status=p["status"], decision_reason=p["reason"], decided_by=p["actor"], decided_at=NOW)
                return Result([dict(r)])
            return Result()
        if sql.startswith("SELECT id,user_id,start_date") and "WHERE user_id=:id ORDER BY" in sql:
            rows = sorted((r for r in s.rows if r["user_id"] == p["id"]), key=lambda r: (r["start_date"], r["id"]), reverse=True)
            return Result([dict(r) for r in rows])
        if sql.startswith("SELECT h.id,h.user_id"):
            assert "h.user_id<>:actor" in sql
            rows = [r for r in s.rows if r["user_id"] != p["actor"] and (not ("h.status=:status" in sql) or r["status"] == p["status"])
                    and (not ("h.start_date<=:last" in sql) or r["start_date"] <= p["last"])
                    and (not ("h.end_date>=:first" in sql) or r["end_date"] >= p["first"])]
            return Result([dict(r, full_name=s.users[r["user_id"]][2], role_name="Role") for r in rows])
        raise AssertionError("unexpected SQL: " + sql)


@pytest.fixture
def state():
    return State()


@pytest.fixture
def client(monkeypatch, state):
    monkeypatch.setattr("app.middleware.auth_middleware.decode_user_token", lambda token: {"user": TOKENS[token]})
    monkeypatch.setattr(hs, "SessionLocal", lambda: FakeDB(state))
    monkeypatch.setattr(hs, "_today", lambda: TODAY)
    return create_app().test_client()


def auth(role):
    return {"Authorization": f"Bearer {role}"}


def make(client, role="staff", **body):
    payload = {"start_date": "2026-03-09", "end_date": "2026-03-13"}
    payload.update(body)
    return client.post("/api/me/holiday-requests", json=payload, headers=auth(role))


# ---- permissions and authentication ------------------------------------------------------------

def test_permission_grants():
    for role in ps.APPLICATION_ROLES:
        held = set(ps.permissions_for_role(role))
        assert ps.REQUEST_HOLIDAY in held
        assert (ps.DECIDE_HOLIDAY_REQUESTS in held) is (role == ps.ROLE_MANAGER)


def test_all_holiday_routes_require_authentication(client):
    assert client.get("/api/me/holiday-requests").status_code == 401
    assert client.post("/api/me/holiday-requests", json={}).status_code == 401
    assert client.post("/api/me/holiday-requests/1/cancel").status_code == 401
    assert client.get("/api/holiday-requests").status_code == 401
    assert client.post("/api/holiday-requests/1/approve").status_code == 401
    assert client.post("/api/holiday-requests/1/reject", json={"reason": "x"}).status_code == 401


# ---- pure rules ----------------------------------------------------------------------------------

def test_days_count_tuesday_to_sunday_with_half_days():
    mon, tue, fri, sat, sun, nextmon, nexttue = (date(2026, 3, 9), date(2026, 3, 10), date(2026, 3, 13), date(2026, 3, 14),
                                                 date(2026, 3, 15), date(2026, 3, 16), date(2026, 3, 17))
    assert hs.WORKING_DAYS == (1, 2, 3, 4, 5, 6)
    assert hs.count_days(tue, fri, False, False) == 4
    assert hs.count_days(mon, fri, False, False) == 4  # Monday is not deducted
    assert hs.count_days(sat, sun, False, False) == 2  # the weekend counts, including a Sunday
    assert hs.count_days(sun, sun, False, False) == 1
    assert hs.count_days(tue, nextmon, False, False) == 6  # Tuesday to the next Monday: Monday free
    assert hs.count_days(mon, nexttue, False, False) == 7
    assert hs.count_days(tue, fri, True, False) == Fraction(7, 2)
    assert hs.count_days(sun, sun, True, False) == Fraction(1, 2)
    assert hs.count_days(fri, nexttue, True, True) == 3  # Fri, Sat, Sun, Tue = 4 days less two halves
    assert hs.count_days(sat, nextmon, True, False) == Fraction(3, 2)


def test_monday_only_is_refused_and_a_monday_half_day_is_refused():
    with pytest.raises(StaffValidationError) as error:
        hs.count_days(date(2026, 3, 9), date(2026, 3, 9), False, False)
    assert "end_date" in error.value.fields and "Monday" in error.value.fields["end_date"]
    with pytest.raises(StaffValidationError) as error:
        hs.count_days(date(2026, 3, 9), date(2026, 3, 11), True, False)  # half day on a Monday
    assert "start_half_day" in error.value.fields
    with pytest.raises(StaffValidationError) as error:
        hs.count_days(date(2026, 3, 10), date(2026, 3, 16), False, True)
    assert "end_half_day" in error.value.fields


def test_single_day_cannot_be_two_half_days():
    with pytest.raises(StaffValidationError) as error:
        hs.count_days(date(2026, 3, 9), date(2026, 3, 9), True, True)
    assert "end_half_day" in error.value.fields


def test_earned_days_accrue_monthly_and_cap_at_25():
    assert hs.earned_days(date(2026, 7, 1), 2026, date(2026, 12, 31)) == Fraction(25 * 6, 12)  # 12.5
    assert hs.earned_days(date(2026, 7, 2), 2026, date(2026, 12, 31)) == Fraction(25 * 5, 12)  # start month not counted
    assert hs.earned_days(date(2026, 7, 1), 2026, date(2026, 3, 31)) == 0
    assert hs.earned_days(date(2020, 1, 1), 2026, date(2026, 3, 31)) == Fraction(75, 12)
    assert hs.earned_days(date(2020, 1, 1), 2026, date(2026, 12, 31)) == 25
    assert hs.earned_days(None, 2026, date(2026, 12, 31)) == 0
    assert hs.earned_days(date(2027, 1, 1), 2026, date(2026, 12, 31)) == 0


def test_available_rounds_down_to_half_day_and_never_negative():
    assert hs.available_days(Fraction(75, 12), 0) == 6  # 6.25 -> 6.0
    assert hs.available_days(Fraction(100, 12), 0) == 8  # 8.33 -> 8.0
    assert hs.available_days(Fraction(130, 12), 0) == Fraction(21, 2)  # 10.83 -> 10.5
    assert hs.available_days(Fraction(1), Fraction(3)) == 0


# ---- create ----------------------------------------------------------------------------------------

def test_create_counts_days_audits_and_notifies_active_managers_only(client, state):
    response = make(client, note="  Family trip  ", user_id=5)  # a body user id is ignored
    body = response.get_json()
    assert response.status_code == 201 and body["status"] == "pending" and body["days"] == 4  # Monday 9 to Friday 13: Monday is free
    assert body["note"] == "Family trip"
    assert state.rows[0]["user_id"] == 9
    assert state.audit == [{"actor": 9, "target": 9, "action": events.HOLIDAY_REQUESTED,
                            "metadata": {"request_id": 1, "start_date": "2026-03-09", "end_date": "2026-03-13", "days": 4.0}}]
    assert sorted(n["recipient"] for n in state.notes) == [1, 2]  # not the suspended manager, not the requester
    assert all(n["event"] == "holiday_requested" and "Wendy Waiter" in n["body"] for n in state.notes)
    assert state.locks == [(88 << 40) + 9] and state.commits == 1


def test_sunday_request_counts_and_monday_only_returns_clear_400(client, state):
    response = make(client, start_date="2026-03-15", end_date="2026-03-15")  # a Sunday
    assert response.status_code == 201 and response.get_json()["days"] == 1
    refused = make(client, start_date="2026-03-16", end_date="2026-03-16")  # a Monday
    assert refused.status_code == 400 and "Monday" in refused.get_json()["error"]["fields"]["end_date"]
    assert len(state.rows) == 1


def test_management_requester_notifies_only_the_other_active_managers(client, state):
    assert make(client, "manager").status_code == 201
    assert [n["recipient"] for n in state.notes] == [2]  # not the requester (1), not the suspended manager (3)
    assert state.notes[0]["source"] == state.rows[0]["id"] and state.notes[0]["event"] == "holiday_requested"


@pytest.mark.parametrize("role,uid", [("supervisor", 8), ("manager", 1), ("staff", 9)])
def test_every_role_can_request_for_itself(client, state, role, uid):
    state.start_dates[8] = date(2025, 1, 1)
    assert make(client, role).status_code == 201
    assert state.rows[0]["user_id"] == uid


def test_half_day_request_counts_half(client):
    body = make(client, start_date="2026-03-10", start_half_day=True, end_half_day=True).get_json()
    assert body["days"] == 3 and body["start_half_day"] is True  # Tue-Fri less two halves; Monday start is free


@pytest.mark.parametrize("payload,field", [
    ({"end_date": "2026-03-06"}, "end_date"),                      # end before start
    ({"start_date": "2026-03-01", "end_date": "2026-03-03"}, "start_date"),  # past
    ({"note": "x" * 501}, "note"),
    ({"start_date": "2026-03-09", "end_date": "2026-03-09", "start_half_day": True, "end_half_day": True}, "end_half_day"),
    ({"start_half_day": "yes"}, "start_half_day"),
    ({"start_date": "09/03/2026"}, "start_date"),
    ({"end_date": None}, "end_date"),
    ({"start_date": "2026-12-28", "end_date": "2027-01-04"}, "end_date"),  # spans two years
    ({"start_date": "2026-03-16", "end_date": "2026-03-16"}, "end_date"),  # Monday only (restaurant closed)
    ({"start_date": "2026-03-09", "end_date": "2026-03-11", "start_half_day": True}, "start_half_day"),  # half day on a Monday
])
def test_invalid_requests_are_refused_without_writes(client, state, payload, field):
    response = make(client, **payload)
    assert response.status_code == 400
    assert field in response.get_json()["error"]["fields"]
    assert state.rows == [] and state.audit == [] and state.notes == []


def test_non_object_body_is_refused(client):
    assert client.post("/api/me/holiday-requests", json=[1], headers=auth("staff")).status_code == 400
    assert client.post("/api/me/holiday-requests", data="x", headers=auth("staff")).status_code == 400


def test_note_of_exactly_500_is_accepted_and_blank_note_is_dropped(client):
    assert make(client, note="x" * 500).status_code == 201
    assert make(client, start_date="2026-03-24", end_date="2026-03-24", note="   ").get_json()["note"] is None


def test_overlap_becomes_clear_409_and_nothing_else_is_written(client, state):
    assert make(client).status_code == 201
    audits, notes = len(state.audit), len(state.notes)
    response = make(client, start_date="2026-03-13", end_date="2026-03-13")
    assert response.status_code == 409 and response.get_json()["error"]["code"] == "HOLIDAY_OVERLAP"
    assert "overlap" in response.get_json()["error"]["message"]
    assert len(state.audit) == audits and len(state.notes) == notes and state.rollbacks == 1


def test_cancelled_and_rejected_requests_do_not_block_or_count(client, state):
    state.add(9, date(2026, 3, 9), date(2026, 3, 13), 5, status="cancelled")
    state.add(9, date(2026, 3, 9), date(2026, 3, 13), 5, status="rejected", decision_reason="Busy", decided_by=1, decided_at=NOW)
    assert make(client).status_code == 201


# ---- allowance ------------------------------------------------------------------------------------

def test_allowance_refuses_request_over_days_earned_by_last_day(client, state):
    # user 8 started 1 Jul 2026: nothing earned on 31 Aug before 1 Aug... Jul 1 and Aug 1 counted -> 2 months = 4.166 -> 4.0
    response = make(client, "supervisor", start_date="2026-08-03", end_date="2026-08-10")  # 6 days
    assert response.status_code == 409 and response.get_json()["error"]["code"] == "HOLIDAY_ALLOWANCE_EXCEEDED"
    assert "4 holiday days are available" in response.get_json()["error"]["message"]
    assert make(client, "supervisor", start_date="2026-08-03", end_date="2026-08-06").status_code == 201  # exactly 4


def test_pending_and_approved_count_against_allowance(client, state):
    state.start_dates[9] = date(2026, 7, 1)
    state.add(9, date(2026, 10, 6), date(2026, 10, 10), 5, status="approved", decided_by=1, decided_at=NOW)
    state.add(9, date(2026, 11, 3), date(2026, 11, 7), 5, status="pending")
    # by 31 Dec: 12.5 earned, 10 used -> 2.5 available
    assert make(client, start_date="2026-12-01", end_date="2026-12-03").status_code == 409  # 3 days
    assert make(client, start_date="2026-12-01", end_date="2026-12-02", end_half_day=True).status_code == 201  # 1.5


def test_allowance_is_per_calendar_year(client, state):
    state.add(9, date(2026, 11, 2), date(2026, 11, 6), 5, status="approved", decided_by=1, decided_at=NOW)
    assert make(client, start_date="2027-01-04", end_date="2027-01-05").status_code == 201  # 2.08 earned in 2027, 5 used in 2026


def test_no_start_date_on_profile_means_nothing_earned(client, state):
    state.start_dates.pop(9)
    assert make(client).status_code == 409


def test_summary_returns_earned_approved_pending_remaining(client, state):
    state.add(9, date(2026, 5, 4), date(2026, 5, 8), 5, status="approved", decided_by=1, decided_at=NOW)
    state.add(9, date(2026, 6, 1), date(2026, 6, 2), 2, status="pending")
    state.add(9, date(2026, 7, 1), date(2026, 7, 2), 2, status="cancelled")
    allowance = client.get("/api/me/holiday-requests", headers=auth("staff")).get_json()["allowance"]
    # TODAY is 2 March: months Jan, Feb, Mar = 3 -> 6.25 earned; 6.25 - 7 -> 0
    assert allowance == {"year": 2026, "annual_allowance": 25, "earned": 6.25, "approved": 5.0, "pending": 2.0, "remaining": 0.0}
    assert client.get("/api/me/holiday-requests?year=2027", headers=auth("staff")).get_json()["allowance"]["earned"] == 25.0
    assert client.get("/api/me/holiday-requests?year=abc", headers=auth("staff")).status_code == 400


def test_cumulative_allowance_accepts_and_approves_in_either_order(client, state):
    # employed 1 Jul 2026: 2 months by 31 Aug (4.0), 6 months by 31 Dec (12.5)
    for order in (("aug", "dec"), ("dec", "aug")):
        state.rows.clear()
        ids = {}
        spans = {"aug": ("2026-08-04", "2026-08-07"), "dec": ("2026-12-01", "2026-12-06")}  # 4 days, 6 days
        for key in order:
            r = make(client, "supervisor", start_date=spans[key][0], end_date=spans[key][1])
            assert r.status_code == 201, (order, key, r.get_json())
            ids[key] = r.get_json()["id"]
        for key in order:
            r = client.post(f"/api/holiday-requests/{ids[key]}/approve", headers=auth("manager"))
            assert r.status_code == 200, (order, key, r.get_json())


AUG, NOV, DEC = (("2026-08-04", "2026-08-07"), ("2026-11-03", "2026-11-05"), ("2026-12-01", "2026-12-06"))  # 4, 3 and 6 days


def _book(client, span):
    return make(client, "supervisor", start_date=span[0], end_date=span[1])


def test_overdraw_is_refused_whatever_the_booking_order(client, state):
    # employed 1 Jul 2026: 4.0 earned by 31 Aug, 10.0 by 5 Nov, 12.5 by 31 Dec. 4 + 3 + 6 = 13 > 12.5
    # Aug and Dec are accepted first; the November request then overdraws December (earlier end, later overdraw).
    assert _book(client, DEC).status_code == 201
    assert _book(client, AUG).status_code == 201
    refused = _book(client, NOV)
    assert refused.status_code == 409 and refused.get_json()["error"]["code"] == "HOLIDAY_ALLOWANCE_EXCEEDED"
    assert "overdraw an earlier holiday" in refused.get_json()["error"]["message"]
    # the other order: December is the request that does not fit
    state.rows.clear()
    assert _book(client, NOV).status_code == 201
    assert _book(client, AUG).status_code == 201
    refused = _book(client, DEC)
    assert refused.status_code == 409 and "available" in refused.get_json()["error"]["message"]
    # a request that overdraws its own date is refused even when the year total would fit
    state.rows.clear()
    assert _book(client, ("2026-08-03", "2026-08-09")).status_code == 409  # 6 days, 4.0 earned by 9 Aug


def test_approve_uses_the_same_cumulative_rule(client, state):
    state.add(8, date(2026, 8, 4), date(2026, 8, 7), 4)
    state.add(8, date(2026, 12, 1), date(2026, 12, 6), 6)
    for rid in (1, 2):
        assert client.post(f"/api/holiday-requests/{rid}/approve", headers=auth("manager")).status_code == 200
    # an extra pending row that overdraws August makes approval of that row fail but not of the others
    state.rows.clear()
    state.add(8, date(2026, 8, 3), date(2026, 8, 10), 6)  # needs 6, only 4 earned by 10 Aug
    response = client.post("/api/holiday-requests/3/approve", headers=auth("manager"))
    assert response.status_code == 409 and response.get_json()["error"]["code"] == "HOLIDAY_ALLOWANCE_EXCEEDED"


def test_today_uses_europe_london_not_the_server_date(monkeypatch):
    class Fixed(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 7, 1, 23, 30, tzinfo=timezone.utc).astimezone(tz)  # 00:30 on 2 July in London (BST)

    monkeypatch.setattr(hs, "datetime", Fixed)
    assert hs._today() == date(2026, 7, 2)
    with pytest.raises(StaffValidationError):
        hs.validate_new_request({"start_date": "2026-07-01", "end_date": "2026-07-01"}, hs._today())


# ---- own-data isolation and cancel ----------------------------------------------------------------

@pytest.mark.parametrize("role,uid", [("staff", 9), ("supervisor", 8)])
def test_own_list_shows_only_the_session_users_rows(client, state, role, uid):
    state.start_dates[8] = date(2025, 1, 1)
    mine = state.add(uid, date(2026, 4, 6), date(2026, 4, 7), 2)
    state.add(5, date(2026, 4, 6), date(2026, 4, 7), 2)
    body = client.get("/api/me/holiday-requests?user_id=5", headers=auth(role)).get_json()
    assert [r["id"] for r in body["requests"]] == [mine["id"]]
    assert "user_id" not in body["requests"][0]


@pytest.mark.parametrize("role", ["staff", "supervisor", "manager"])
def test_cancel_of_another_users_request_is_404_and_leaves_it_untouched(client, state, role):
    row = state.add(5, date(2026, 4, 6), date(2026, 4, 7), 2)
    response = client.post(f"/api/me/holiday-requests/{row['id']}/cancel", headers=auth(role))
    assert response.status_code == 404 and row["status"] == "pending" and state.audit == []


def test_cancel_own_pending_is_audited_and_decided_rows_cannot_be_cancelled(client, state):
    pending = state.add(9, date(2026, 4, 6), date(2026, 4, 7), 2)
    approved = state.add(9, date(2026, 5, 4), date(2026, 5, 5), 2, status="approved", decided_by=1, decided_at=NOW)
    assert client.post(f"/api/me/holiday-requests/{pending['id']}/cancel", headers=auth("staff")).get_json()["status"] == "cancelled"
    assert state.audit[-1]["action"] == events.HOLIDAY_CANCELLED and state.audit[-1]["actor"] == 9
    again = client.post(f"/api/me/holiday-requests/{pending['id']}/cancel", headers=auth("staff"))
    other = client.post(f"/api/me/holiday-requests/{approved['id']}/cancel", headers=auth("staff"))
    assert again.status_code == other.status_code == 409 and approved["status"] == "approved"
    assert client.post("/api/me/holiday-requests/999/cancel", headers=auth("staff")).status_code == 404


# ---- Management list and decisions ----------------------------------------------------------------

@pytest.mark.parametrize("role", ["staff", "supervisor"])
def test_staff_and_supervisor_cannot_list_or_decide(client, state, role):
    row = state.add(5, date(2026, 4, 6), date(2026, 4, 7), 2)
    assert client.get("/api/holiday-requests", headers=auth(role)).status_code == 403
    assert client.post(f"/api/holiday-requests/{row['id']}/approve", headers=auth(role)).status_code == 403
    assert client.post(f"/api/holiday-requests/{row['id']}/reject", json={"reason": "No"}, headers=auth(role)).status_code == 403
    assert row["status"] == "pending" and state.audit == [] and state.notes == []


def test_manager_lists_all_with_filters(client, state):
    state.add(9, date(2026, 4, 6), date(2026, 4, 7), 2)
    state.add(5, date(2026, 6, 1), date(2026, 6, 2), 2, status="approved", decided_by=1, decided_at=NOW)
    everyone = client.get("/api/holiday-requests", headers=auth("manager")).get_json()["requests"]
    assert {r["user_id"] for r in everyone} == {9, 5} and everyone[0]["full_name"]
    assert [r["user_id"] for r in client.get("/api/holiday-requests?status=approved", headers=auth("manager")).get_json()["requests"]] == [5]
    window = client.get("/api/holiday-requests?from=2026-05-01&to=2026-06-30", headers=auth("manager")).get_json()["requests"]
    assert [r["user_id"] for r in window] == [5]
    for query in ("status=bogus", "from=2026-13-01", "from=2026-06-30&to=2026-06-01"):
        assert client.get("/api/holiday-requests?" + query, headers=auth("manager")).status_code == 400


def test_manager_list_leaves_out_the_actors_own_requests(client, state):
    state.add(1, date(2026, 4, 7), date(2026, 4, 8), 2)
    state.add(9, date(2026, 4, 7), date(2026, 4, 8), 2)
    assert [r["user_id"] for r in client.get("/api/holiday-requests", headers=auth("manager")).get_json()["requests"]] == [9]
    assert [r["user_id"] for r in client.get("/api/holiday-requests", headers=auth("manager2")).get_json()["requests"]] == [1, 9]


@pytest.mark.parametrize("path,body", [("approve", None), ("reject", {"reason": "No"})])
def test_management_cannot_approve_or_reject_their_own_request(client, state, path, body):
    row = state.add(1, date(2026, 4, 7), date(2026, 4, 8), 2)
    response = client.post(f"/api/holiday-requests/{row['id']}/{path}", json=body, headers=auth("manager"))
    assert response.status_code == 403 and response.get_json()["error"]["code"] == "HOLIDAY_OWN_REQUEST"
    assert "own" in response.get_json()["error"]["message"]
    assert row["status"] == "pending" and row["decided_by"] is None and state.audit == [] and state.notes == []
    assert state.rollbacks == 1 and state.locks == [(88 << 40) + 1]  # refused inside the locked transaction
    # another Management user can still decide it
    assert client.post(f"/api/holiday-requests/{row['id']}/{path}", json=body, headers=auth("manager2")).status_code == 200


def test_approve_sets_decision_audits_and_notifies_the_requester(client, state):
    row = state.add(9, date(2026, 4, 6), date(2026, 4, 10), 5)
    response = client.post(f"/api/holiday-requests/{row['id']}/approve", headers=auth("manager"))
    assert response.status_code == 200 and response.get_json()["status"] == "approved"
    assert row["decided_by"] == 1 and row["decided_at"] == NOW
    assert state.audit[-1] == {"actor": 1, "target": 9, "action": events.HOLIDAY_APPROVED,
                               "metadata": {"request_id": row["id"], "start_date": "2026-04-06", "end_date": "2026-04-10", "days": 5.0}}
    note = state.notes[-1]
    assert note["recipient"] == 9 and note["event"] == "holiday_decided" and "approved" in note["body"]
    assert state.locks[-1] == (88 << 40) + 9


def test_reject_requires_a_non_blank_reason_and_sends_it_to_the_requester(client, state):
    row = state.add(9, date(2026, 4, 6), date(2026, 4, 10), 5)
    url = f"/api/holiday-requests/{row['id']}/reject"
    for body in ({}, {"reason": ""}, {"reason": "   "}, {"reason": 5}, {"reason": "x" * 501}, None):
        response = client.post(url, json=body, headers=auth("manager")) if body is not None else client.post(url, headers=auth("manager"))
        assert response.status_code == 400 and "reason" in response.get_json()["error"]["fields"]
    assert row["status"] == "pending" and state.audit == []
    response = client.post(url, json={"reason": "  Busy week  "}, headers=auth("manager"))
    assert response.status_code == 200 and row["decision_reason"] == "Busy week" and row["decided_by"] == 1
    assert state.audit[-1]["action"] == events.HOLIDAY_REJECTED and state.audit[-1]["target"] == 9
    assert "Busy week" in state.notes[-1]["body"] and state.notes[-1]["recipient"] == 9


def test_a_request_is_decided_only_once_and_only_while_pending(client, state):
    row = state.add(9, date(2026, 4, 6), date(2026, 4, 10), 5)
    assert client.post(f"/api/holiday-requests/{row['id']}/approve", headers=auth("manager")).status_code == 200
    notes = len(state.notes)
    for path, body in (("approve", None), ("reject", {"reason": "Late"})):
        response = client.post(f"/api/holiday-requests/{row['id']}/{path}", json=body, headers=auth("manager2"))
        assert response.status_code == 409 and response.get_json()["error"]["code"] == "HOLIDAY_NOT_PENDING"
    cancelled = state.add(9, date(2026, 5, 4), date(2026, 5, 5), 2, status="cancelled")
    assert client.post(f"/api/holiday-requests/{cancelled['id']}/approve", headers=auth("manager")).status_code == 409
    assert row["status"] == "approved" and len(state.notes) == notes
    assert client.post("/api/holiday-requests/999/approve", headers=auth("manager")).status_code == 404
    assert client.post("/api/holiday-requests/999/reject", json={"reason": "x"}, headers=auth("manager")).status_code == 404


def test_approve_rechecks_the_allowance(client, state):
    row = state.add(9, date(2026, 4, 6), date(2026, 4, 10), 5)
    state.start_dates[9] = date(2026, 4, 1)  # earned by 10 April is now 4 x 25/12 ... only Apr 1 counts: 2.08
    response = client.post(f"/api/holiday-requests/{row['id']}/approve", headers=auth("manager"))
    assert response.status_code == 409 and response.get_json()["error"]["code"] == "HOLIDAY_ALLOWANCE_EXCEEDED"
    assert row["status"] == "pending" and state.audit == [] and state.notes == []
    # a rejection does not need the allowance
    assert client.post(f"/api/holiday-requests/{row['id']}/reject", json={"reason": "Over allowance"}, headers=auth("manager")).status_code == 200


def test_approving_does_not_double_count_the_request_itself(client, state):
    state.start_dates[9] = date(2026, 1, 1)  # 4 months by 30 April -> 8.33 -> 8.0 available
    row = state.add(9, date(2026, 4, 27), date(2026, 5, 1), 5)  # earned by 1 May: 5 months = 10.4 -> 10
    assert client.post(f"/api/holiday-requests/{row['id']}/approve", headers=auth("manager")).status_code == 200


def test_inactive_actor_is_refused(client, state):
    state.users[9] = ("staff", "suspended", "Wendy Waiter")
    assert make(client).status_code == 403
    assert state.rows == []


def test_audit_schema_rejects_bad_holiday_metadata():
    with pytest.raises(ValueError):
        events.build_audit_metadata(events.HOLIDAY_REQUESTED, request_id=1, start_date="2026-03-09", end_date="2026-03-13", days=0.3)
    with pytest.raises(ValueError):
        events.build_audit_metadata(events.HOLIDAY_REJECTED, request_id=1, start_date="2026-03-09", end_date="2026-03-13", days=1, reason="free text")


# ---- shift flag helper -----------------------------------------------------------------------------

def test_on_holiday_matches_inclusive_ranges_only():
    ranges = [(date(2026, 4, 6), date(2026, 4, 8))]
    assert hs.on_holiday(ranges, date(2026, 4, 6)) and hs.on_holiday(ranges, date(2026, 4, 8))
    assert not hs.on_holiday(ranges, date(2026, 4, 9)) and not hs.on_holiday([], date(2026, 4, 6))
