"""#84 P2: own documents, demonstration payslips and the Management shift overview.

Synthetic example.invalid data, an in-memory SQL stand-in and a fake bucket; no
database, storage or credential.
"""
import json
from datetime import date, time
from decimal import Decimal

import pytest

from app import create_app
from app.services import document_storage_service as storage
from app.services import permission_service as ps
from app.services import staff_audit_events as events
from app.services import staff_document_service as docs
from app.services import staff_payroll_service as payroll
from app.services.staff_validation_service import StaffValidationError

DOC_OWN = "0f8fad5b-d9cb-469f-a165-70867728950e"
DOC_OTHER = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
DOC_OLD = "11111111-2222-4333-8444-555555555555"
PROFILE_ONLY_FIELDS = ("email", "phone", "address", "national_insurance", "date_of_birth", "passport", "postcode")
TOKENS = {"manager": {"id": 1, "role": "manager"}, "supervisor": {"id": 8, "role": "supervisor"},
          "staff": {"id": 9, "role": "staff"}, "suspended": {"id": 10, "role": "staff"}}


class Result:
    def __init__(self, rows=(), scalar=None):
        self.rows, self._scalar = list(rows), scalar

    def mappings(self):
        return self

    def first(self):
        return self.rows[0] if self.rows else None

    def all(self):
        return self.rows

    def scalar(self):
        return self._scalar


def _shift(uid, day, start, end, hours):
    return {"user_id": uid, "shift_date": day, "start_time": start, "end_time": end, "hours": Decimal(hours)}


class State:
    def __init__(self):
        self.users = {
            1: {"id": 1, "role": "manager", "status": "active", "full_name": "Olive Owner", "role_name": "Owner", "branch": "Management",
                "email": "owner@example.invalid"},
            8: {"id": 8, "role": "supervisor", "status": "active", "full_name": "Sid Super", "role_name": "Supervisor",
                "branch": "Front of house", "email": "sid@example.invalid"},
            9: {"id": 9, "role": "staff", "status": "active", "full_name": "Wendy Waiter", "role_name": "Waiter",
                "branch": "Front of house", "email": "wendy@example.invalid"},
            5: {"id": 5, "role": "staff", "status": "active", "full_name": "Pat Pizza", "role_name": "Pizza",
                "branch": "Kitchen", "email": "pat@example.invalid"},
            10: {"id": 10, "role": "staff", "status": "suspended", "full_name": "Sam Suspended", "role_name": "Waiter",
                 "branch": "Front of house", "email": "sam@example.invalid"},
        }
        self.profiles = {1: ("fixed", Decimal("52000.00")), 8: ("hourly", Decimal("16.00")),
                         9: ("hourly", Decimal("13.255")), 5: ("hourly", Decimal("14.00"))}
        self.shifts = [
            _shift(9, date(2026, 10, 3), time(10, 0), time(18, 30), "8.50"),
            _shift(9, date(2026, 10, 4), time(17, 0), time(23, 0), "6.00"),
            _shift(9, date(2026, 11, 2), time(9, 0), time(12, 20), "3.33"),
            _shift(5, date(2026, 10, 3), time(10, 0), time(18, 0), "8.00"),
            _shift(1, date(2026, 10, 5), time(9, 0), time(17, 0), "8.00"),
        ]
        self.documents = {
            DOC_OWN: {"id": DOC_OWN, "user_id": 9, "doc_type": "passport", "state": "stored",
                      "content_type": "application/pdf", "size_bytes": 100, "storage_key": "k/own", "uploaded_at": None},
            DOC_OLD: {"id": DOC_OLD, "user_id": 9, "doc_type": "cv", "state": "superseded",
                      "content_type": "application/pdf", "size_bytes": 100, "storage_key": "k/old", "uploaded_at": None},
            DOC_OTHER: {"id": DOC_OTHER, "user_id": 5, "doc_type": "passport", "state": "stored",
                        "content_type": "application/pdf", "size_bytes": 100, "storage_key": "k/other", "uploaded_at": None},
        }
        self.audit = []
        self.holidays = []  # #88: approved (user_id, start_date, end_date) rows


class FakeDB:
    def __init__(self, state):
        self.state, self.commits, self.rollbacks = state, 0, 0

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def execute(self, query, params=None):
        sql, p, s = " ".join(str(query).split()), params or {}, self.state
        if "SELECT id,role,status FROM public.users WHERE id=:id FOR SHARE" in sql:
            user = s.users.get(p["id"])
            return Result([{k: user[k] for k in ("id", "role", "status")}] if user else [])
        if "INSERT INTO public.staff_account_audit" in sql:
            s.audit.append({"actor": p["actor"], "target": p["target"], "action": p["action"],
                            "metadata": json.loads(p["metadata"])})
            return Result()
        if sql.startswith("SELECT id,doc_type,state,content_type,size_bytes,uploaded_at FROM public.staff_documents"):
            rows = [dict(d) for d in s.documents.values() if d["user_id"] == p["id"] and d["state"] == "stored"]
            return Result(rows)
        if sql.startswith("SELECT id,doc_type,content_type,storage_key FROM public.staff_documents"):
            d = s.documents.get(p["id"])
            return Result([dict(d)] if d and d["user_id"] == p["user_id"] and d["state"] == "stored" else [])
        if sql.startswith("SELECT u.full_name,sr.role_name FROM public.users u"):
            user = s.users.get(p["id"])
            return Result([{"full_name": user["full_name"], "role_name": user["role_name"]}] if user else [])
        if sql.startswith("SELECT salary_type,salary_amount FROM public.staff_profiles"):
            pay = s.profiles.get(p["id"])
            return Result([{"salary_type": pay[0], "salary_amount": pay[1]}] if pay else [])
        if "GROUP BY 1" in sql:
            months = {}
            for row in s.shifts:
                if row["user_id"] == p["id"]:
                    entry = months.setdefault(row["shift_date"].strftime("%Y-%m"), [Decimal("0"), 0])
                    entry[0] += row["hours"]
                    entry[1] += 1
            return Result([{"month": m, "hours": v[0], "shifts": v[1]} for m, v in sorted(months.items(), reverse=True)])
        if sql.startswith("SELECT sum(hours) AS hours"):
            rows = [r for r in s.shifts if r["user_id"] == p["id"] and p["first"] <= r["shift_date"] < p["following"]]
            return Result([{"hours": sum((r["hours"] for r in rows), Decimal("0")) if rows else None, "shifts": len(rows)}])
        if sql.startswith("SELECT u.id,u.full_name,sr.role_name,sr.branch"):
            assert "email" not in sql and "date_of_birth" not in sql and "passport" not in sql and "address" not in sql
            out = []
            for uid, user in sorted(s.users.items()):
                pay = s.profiles.get(uid)
                has = any(r["user_id"] == uid and p["first"] <= r["shift_date"] <= p["last"] for r in s.shifts)
                if user["status"] == "active" or has:
                    out.append({"id": uid, "full_name": user["full_name"], "role_name": user["role_name"],
                                "branch": user["branch"], "salary_type": pay[0] if pay else None,
                                "salary_amount": pay[1] if pay else None})
            return Result(out)
        if sql.startswith("SELECT user_id,shift_date,start_time,end_time,hours FROM public.staff_shifts"):
            return Result([dict(r) for r in s.shifts if p["first"] <= r["shift_date"] <= p["last"]])
        if sql.startswith("SELECT shift_date,start_time,end_time,hours FROM public.staff_shifts"):
            rows = [r for r in s.shifts if r["user_id"] == p["id"] and p["first"] <= r["shift_date"] <= p["last"]]
            return Result([dict(r) for r in sorted(rows, key=lambda r: (r["shift_date"], r["start_time"]))])
        if sql.startswith("SELECT user_id,start_date,end_date FROM public.holiday_requests"):
            return Result([{"user_id": u, "start_date": a, "end_date": b} for u, a, b in s.holidays
                           if a <= p["last"] and b >= p["first"] and p.get("id", u) == u])
        raise AssertionError("unexpected SQL: " + sql)


class FakeStorage:
    def __init__(self):
        self.signed = []
        self.inline_flags = []

    def create_signed_url(self, key, download_name="document", inline=False):
        self.signed.append((key, download_name))
        self.inline_flags.append(inline)
        return {"url": "https://files.example.invalid/signed?token=SECRET", "expires_in": 60}


@pytest.fixture
def state():
    return State()


@pytest.fixture
def client(monkeypatch, state):
    monkeypatch.setattr("app.middleware.auth_middleware.decode_user_token", lambda token: {"user": TOKENS[token]})
    for module in (docs, payroll):
        monkeypatch.setattr(module, "SessionLocal", lambda: FakeDB(state))
    return create_app().test_client()


@pytest.fixture
def bucket(monkeypatch):
    fake = FakeStorage()
    monkeypatch.setattr(docs, "get_storage_client", lambda: fake)
    return fake


def auth(role):
    return {"Authorization": f"Bearer {role}"}


# ---- permissions ------------------------------------------------------------------------------

def test_permission_grants():
    own = {ps.VIEW_OWN_DOCUMENTS, ps.VIEW_OWN_PAYSLIPS}
    mgmt_only = {ps.VIEW_STAFF_PAYSLIPS, ps.VIEW_STAFF_SHIFTS}
    for role in ps.APPLICATION_ROLES:
        held = set(ps.permissions_for_role(role))
        assert own <= held
        assert (mgmt_only <= held) is (role == ps.ROLE_MANAGER)
        assert not (mgmt_only & held and role != ps.ROLE_MANAGER)


def test_me_routes_require_authentication(client):
    for path in ("/api/me/documents", "/api/me/payslips", "/api/me/payslips/2026-10.pdf"):
        assert client.get(path).status_code == 401
    assert client.post(f"/api/me/documents/{DOC_OWN}/signed-url").status_code == 401


# ---- own documents ----------------------------------------------------------------------------

@pytest.mark.parametrize("role,uid", [("staff", 9), ("supervisor", 8), ("manager", 1)])
def test_own_documents_list_only_the_session_users_stored_rows(client, state, role, uid):
    response = client.get("/api/me/documents?user_id=5", headers=auth(role))  # a query id is ignored
    assert response.status_code == 200
    ids = {d["id"] for d in response.get_json()["documents"]}
    assert ids == {d["id"] for d in state.documents.values() if d["user_id"] == uid and d["state"] == "stored"}
    assert DOC_OTHER not in ids and DOC_OLD not in ids
    assert "storage_key" not in response.get_data(as_text=True)


def test_own_signed_url_is_60_seconds_audited_and_not_cached(client, state, bucket):
    response = client.post(f"/api/me/documents/{DOC_OWN}/signed-url", headers=auth("staff"))
    body = response.get_json()
    assert response.status_code == 200 and body["expires_in"] == 60 and body["url"].startswith("https://")
    assert response.headers["Cache-Control"] == "no-store"
    assert bucket.signed == [("k/own", "passport.pdf")]
    assert state.audit == [{"actor": 9, "target": 9, "action": events.STAFF_DOCUMENT_URL_ISSUED,
                            "metadata": {"document_id": DOC_OWN, "doc_type": "passport", "expires_in": 60}}]


@pytest.mark.parametrize("doc_id", [DOC_OTHER, DOC_OLD, "22222222-3333-4444-8555-666666666666"])
def test_own_signed_url_is_404_for_foreign_superseded_or_unknown_documents(client, state, bucket, doc_id):
    response = client.post(f"/api/me/documents/{doc_id}/signed-url", headers=auth("staff"))
    assert response.status_code == 404 and response.get_json()["error"]["code"] == "DOCUMENT_NOT_FOUND"
    assert bucket.signed == [] and state.audit == []


def test_a_supervisor_cannot_use_another_users_document_through_any_route(client, state, bucket):
    assert client.post(f"/api/me/documents/{DOC_OWN}/signed-url", headers=auth("supervisor")).status_code == 404
    for method, path in (("get", "/api/staff/9/documents"), ("post", f"/api/staff/9/documents/{DOC_OWN}/signed-url")):
        assert getattr(client, method)(path, headers=auth("supervisor")).status_code == 403
        assert getattr(client, method)(path, headers=auth("staff")).status_code == 403
    assert bucket.signed == [] and state.audit == []


def test_inactive_account_is_refused_inside_the_service(client, state):
    assert client.get("/api/me/documents", headers=auth("suspended")).status_code == 403
    assert client.get("/api/me/payslips", headers=auth("suspended")).status_code == 403


def test_management_document_routes_still_work(client, state, bucket):
    assert client.post(f"/api/staff/9/documents/{DOC_OWN}/signed-url", headers=auth("manager")).status_code == 200
    assert client.post(f"/api/staff/5/documents/{DOC_OWN}/signed-url", headers=auth("manager")).status_code == 404


# ---- calculation ------------------------------------------------------------------------------

def test_hours_use_whole_minutes_with_round_half_up():
    assert payroll.hours_between(time(10, 0), time(18, 30)) == Decimal("8.50")
    assert payroll.hours_between(time(9, 0), time(12, 20)) == Decimal("3.33")
    assert payroll.hours_between(time(9, 0), time(9, 1)) == Decimal("0.02")  # 0.01666... rounds up
    for start, end in ((time(10, 0), time(10, 0)), (time(18, 0), time(2, 0)), (time(9, 0), time(0, 0))):  # 24:00 reads as midnight
        with pytest.raises(ValueError):
            payroll.hours_between(start, end)


def test_money_rounds_half_up_to_pence():
    assert payroll.money("0.005") == Decimal("0.01") and payroll.money("1.0049") == Decimal("1.00")
    assert payroll.gross_pay(("hourly", Decimal("13.255")), Decimal("6.00")) == Decimal("79.53")  # 79.53 exactly
    assert payroll.gross_pay(("fixed", Decimal("52000.00")), Decimal("0")) == Decimal("4333.33")
    assert payroll.hourly_rate_for(("fixed", Decimal("52000.00"))) == Decimal("25.00")
    assert payroll.hourly_rate_for(("fixed", Decimal("52001.00"))) == Decimal("25.00")


def test_month_parsing():
    assert payroll.parse_month("2026-12")[1:] == (date(2026, 12, 1), date(2027, 1, 1))
    for bad in ("2026-13", "2026-1", "26-10", "2026-10-01", "../2026", "", None, "1999-01"):
        with pytest.raises(StaffValidationError):
            payroll.parse_month(bad)


# ---- payslips ---------------------------------------------------------------------------------

def test_own_payslip_list_shows_hours_and_gross_for_hourly_staff(client):
    body = client.get("/api/me/payslips", headers=auth("staff")).get_json()
    assert [(p["month"], p["hours"], p["gross_pay"], p["shifts"]) for p in body["payslips"]] == [
        ("2026-11", "3.33", "44.14", 1), ("2026-10", "14.50", "192.20", 2)]
    assert "not a legal document" in body["notice"]


def test_salaried_payslip_is_one_twelfth_with_no_deductions(client):
    body = client.get("/api/me/payslips", headers=auth("manager")).get_json()
    assert body["payslips"][0]["gross_pay"] == "4333.33" and body["payslips"][0]["hours"] == "8.00"
    pdf = client.get("/api/me/payslips/2026-10.pdf", headers=auth("manager")).get_data()
    assert b"Annual salary: GBP 52000.00" in pdf and b"Gross pay: GBP 4333.33" in pdf


def test_own_payslip_pdf_is_titled_watermarked_and_attachment_only(client):
    response = client.get("/api/me/payslips/2026-10.pdf?user_id=5", headers=auth("staff"))
    data = response.get_data()
    assert response.status_code == 200 and response.mimetype == "application/pdf"
    assert data.startswith(b"%PDF") and b"/Title (Payslip)" in data
    assert b"Demonstration payslip, not a legal document" in data
    assert b"Hours worked from assigned shifts: 14.50" in data and b"Gross pay: GBP 192.20" in data
    assert b"Wendy Waiter" in data and b"Pat Pizza" not in data  # query id ignored
    assert b"No tax, National Insurance or pension deductions are shown." in data
    assert response.headers["Content-Disposition"] == 'attachment; filename="payslip-2026-10.pdf"'
    assert response.headers["Cache-Control"] == "no-store"


def test_payslip_errors_are_safe(client, state):
    assert client.get("/api/me/payslips/2026-13.pdf", headers=auth("staff")).status_code == 400
    missing = client.get("/api/me/payslips/2026-09.pdf", headers=auth("staff"))
    assert missing.status_code == 404 and missing.mimetype == "application/json"
    del state.profiles[9]
    unpaid = client.get("/api/me/payslips/2026-10.pdf", headers=auth("staff"))
    assert unpaid.status_code == 409
    assert client.get("/api/me/payslips", headers=auth("staff")).get_json()["payslips"][0]["gross_pay"] is None


# ---- Management equivalents and isolation -----------------------------------------------------

def test_management_can_read_any_staff_payslips_and_the_download_is_audited(client, state):
    listing = client.get("/api/staff/5/payslips", headers=auth("manager"))
    assert listing.status_code == 200 and listing.get_json()["payslips"][0]["gross_pay"] == "112.00"
    assert state.audit == []  # the list shows no document and is not audited
    pdf = client.get("/api/staff/5/payslips/2026-10.pdf", headers=auth("manager"))
    assert pdf.status_code == 200 and b"Pat Pizza" in pdf.get_data()
    assert state.audit == [{"actor": 1, "target": 5, "action": events.STAFF_PAYSLIP_VIEWED, "metadata": {"month": "2026-10"}}]
    assert client.get("/api/staff/99/payslips", headers=auth("manager")).status_code == 404


@pytest.mark.parametrize("role", ["supervisor", "staff"])
@pytest.mark.parametrize("path", ["/api/staff/5/payslips", "/api/staff/9/payslips", "/api/staff/5/payslips/2026-10.pdf",
                                  "/api/staff/9/payslips/2026-10.pdf", "/api/staff/shifts?from=2026-10-01&to=2026-10-31"])
def test_non_management_roles_are_forbidden_from_management_pay_routes(client, state, role, path):
    response = client.get(path, headers=auth(role))
    assert response.status_code == 403 and response.get_json()["error"]["code"] == "FORBIDDEN"
    assert state.audit == []


def test_me_pdf_never_falls_back_to_another_users_shifts(client):
    assert client.get("/api/me/payslips/2026-10.pdf", headers=auth("supervisor")).status_code == 404  # no shifts for user 8


# ---- shifts overview --------------------------------------------------------------------------

def test_shift_overview_lists_staff_pay_and_shifts_without_identity_fields(client):
    response = client.get("/api/staff/shifts?from=2026-10-01&to=2026-10-31", headers=auth("manager"))
    body = response.get_json()
    assert response.status_code == 200 and body["from"] == "2026-10-01" and body["to"] == "2026-10-31"
    people = {p["id"]: p for p in body["staff"]}
    assert set(people) == {1, 5, 8, 9}  # the suspended user has no shifts in range and is omitted
    wendy, owner = people[9], people[1]
    assert wendy["job_role"] == "Waiter" and wendy["hourly_wage"] == "13.26" and wendy["annual_salary"] is None
    assert wendy["total_hours"] == "14.50"
    assert wendy["shifts"][0] == {"date": "2026-10-03", "start": "10:00", "end": "18:30", "hours": "8.50", "holiday_approved": False}
    assert owner["annual_salary"] == "52000.00" and owner["hourly_equivalent"] == "25.00" and owner["hourly_wage"] is None
    assert people[8]["shifts"] == [] and people[8]["total_hours"] == "0.00"
    text = response.get_data(as_text=True)
    assert "example.invalid" not in text
    for person in body["staff"]:
        assert not set(person) & set(PROFILE_ONLY_FIELDS)


@pytest.mark.parametrize("query", ["", "?from=2026-10-01", "?to=2026-10-31", "?from=2026-10-31&to=2026-10-01",
                                   "?from=2026-1-1&to=2026-10-31", "?from=x&to=y", "?from=2026-01-01&to=2026-12-31",
                                   "?from=2026-02-30&to=2026-03-01"])
def test_shift_overview_validates_a_bounded_period(client, query):
    response = client.get("/api/staff/shifts" + query, headers=auth("manager"))
    assert response.status_code == 400 and response.get_json()["error"]["code"] == "INVALID_STAFF_FIELDS"


def test_shift_overview_allows_the_maximum_period(client):
    assert client.get("/api/staff/shifts?from=2026-10-01&to=2026-12-31", headers=auth("manager")).status_code == 200  # 92 days
    assert client.get("/api/staff/shifts?from=2026-10-01&to=2027-01-02", headers=auth("manager")).status_code == 400  # 94 days


# ---- #87 P1: in-browser view (inline) ---------------------------------------------------------

DOC_IMG = "33333333-4444-4555-8666-777777777777"
DOC_DOCX = "44444444-5555-4666-8777-888888888888"


class _SignSession:
    def request(self, method, url, **kwargs):
        class Response:
            status_code = 200

            @staticmethod
            def json():
                return {"signedURL": f"/object/sign/staff-documents/documents/{DOC_OWN}?token=abc.def"}
        return Response()


def test_storage_inline_url_has_no_download_parameter_but_default_keeps_it():
    client = storage.DocumentStorageClient("https://x.example.invalid", "k" * 30, session=_SignSession())
    key = f"documents/{DOC_OWN}"
    default = client.create_signed_url(key, "passport.pdf")
    inline = client.create_signed_url(key, "passport.pdf", inline=True)
    assert "&download=passport.pdf" in default["url"]
    assert "download" not in inline["url"] and inline["expires_in"] == 60 and inline["url"].endswith("token=abc.def")


@pytest.mark.parametrize("how", ["json", "query"])
def test_own_view_mode_returns_inline_link_and_audits_a_view(client, state, bucket, how):
    kwargs = {"json": {"mode": "view"}} if how == "json" else {"query_string": {"mode": "view"}}
    response = client.post(f"/api/me/documents/{DOC_OWN}/signed-url", headers=auth("staff"), **kwargs)
    assert response.status_code == 200 and response.get_json()["expires_in"] == 60
    assert response.headers["Cache-Control"] == "no-store" and response.headers["X-Content-Type-Options"] == "nosniff"
    assert bucket.inline_flags == [True]
    assert state.audit == [{"actor": 9, "target": 9, "action": events.STAFF_DOCUMENT_URL_ISSUED,
                            "metadata": {"document_id": DOC_OWN, "doc_type": "passport", "expires_in": 60, "mode": "view"}}]
    assert "SECRET" not in json.dumps(state.audit)


def test_default_and_explicit_download_stay_attachment_and_unchanged(client, state, bucket):
    client.post(f"/api/me/documents/{DOC_OWN}/signed-url", headers=auth("staff"))
    client.post(f"/api/me/documents/{DOC_OWN}/signed-url", headers=auth("staff"), json={"mode": "download"})
    assert bucket.inline_flags == [False, False]
    assert all("mode" not in entry["metadata"] for entry in state.audit) and len(state.audit) == 2


@pytest.mark.parametrize("mode", ["preview", "", 1, ["view"]])
def test_invalid_mode_is_400_and_issues_nothing(client, state, bucket, mode):
    response = client.post(f"/api/me/documents/{DOC_OWN}/signed-url", headers=auth("staff"), json={"mode": mode})
    assert response.status_code == 400 and response.get_json()["error"]["code"] == "INVALID_STAFF_FIELDS"
    assert bucket.signed == [] and state.audit == []


def test_view_mode_allows_images_but_refuses_other_stored_types(client, state, bucket):
    state.documents[DOC_IMG] = dict(state.documents[DOC_OWN], id=DOC_IMG, content_type="image/png", storage_key="k/img")
    state.documents[DOC_DOCX] = dict(state.documents[DOC_OWN], id=DOC_DOCX, storage_key="k/docx",
                                     content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    ok = client.post(f"/api/me/documents/{DOC_IMG}/signed-url", headers=auth("staff"), json={"mode": "view"})
    assert ok.status_code == 200 and bucket.signed == [("k/img", "passport.png")]
    state.audit.clear()
    refused = client.post(f"/api/me/documents/{DOC_DOCX}/signed-url", headers=auth("staff"), json={"mode": "view"})
    assert refused.status_code == 400 and refused.get_json()["error"]["fields"]["mode"]
    assert len(bucket.signed) == 1 and state.audit == []


def test_view_mode_is_own_only_for_staff_and_supervisor(client, state, bucket):
    body = {"mode": "view"}
    for role in ("staff", "supervisor"):
        assert client.post(f"/api/me/documents/{DOC_OTHER}/signed-url", headers=auth(role), json=body).status_code == 404
        assert client.post(f"/api/staff/5/documents/{DOC_OTHER}/signed-url", headers=auth(role), json=body).status_code == 403
    assert client.post(f"/api/me/documents/{DOC_OWN}/signed-url", headers=auth("supervisor"), json=body).status_code == 404
    assert bucket.signed == [] and state.audit == []


def test_management_view_mode_works_for_any_staff_member_and_is_audited(client, state, bucket):
    response = client.post(f"/api/staff/5/documents/{DOC_OTHER}/signed-url", headers=auth("manager"), json={"mode": "view"})
    assert response.status_code == 200 and bucket.inline_flags == [True]
    assert state.audit[-1]["actor"] == 1 and state.audit[-1]["target"] == 5
    assert state.audit[-1]["metadata"]["mode"] == "view"
    assert client.post(f"/api/staff/5/documents/{DOC_OWN}/signed-url", headers=auth("manager"),
                       json={"mode": "view"}).status_code == 404  # wrong owner
    assert client.post(f"/api/staff/5/documents/{DOC_OTHER}/signed-url", headers=auth("manager"),
                       json={"mode": "bad"}).status_code == 400


def test_payslip_inline_option_and_default_disposition(client, state):
    own = client.get("/api/me/payslips/2026-10.pdf?inline=1", headers=auth("staff"))
    assert own.headers["Content-Disposition"] == 'inline; filename="payslip-2026-10.pdf"'
    assert own.headers["Cache-Control"] == "no-store" and own.headers["X-Content-Type-Options"] == "nosniff"
    assert state.audit == []  # own payslips were never audited
    plain = client.get("/api/me/payslips/2026-10.pdf", headers=auth("staff"))
    assert plain.headers["Content-Disposition"].startswith("attachment;")
    assert plain.headers["X-Content-Type-Options"] == "nosniff"
    off = client.get("/api/me/payslips/2026-10.pdf?inline=0", headers=auth("staff"))
    assert off.headers["Content-Disposition"].startswith("attachment;")
    bad = client.get("/api/me/payslips/2026-10.pdf?inline=yes", headers=auth("staff"))
    assert bad.status_code == 400 and bad.mimetype == "application/json"


def test_management_payslip_view_is_audited_apart_from_a_download(client, state):
    view = client.get("/api/staff/5/payslips/2026-10.pdf?inline=1", headers=auth("manager"))
    assert view.status_code == 200 and view.headers["Content-Disposition"].startswith("inline;")
    assert view.headers["X-Content-Type-Options"] == "nosniff" and view.headers["Cache-Control"] == "no-store"
    download = client.get("/api/staff/5/payslips/2026-10.pdf", headers=auth("manager"))
    assert download.headers["Content-Disposition"].startswith("attachment;")
    assert [a["metadata"] for a in state.audit] == [{"month": "2026-10", "mode": "view"}, {"month": "2026-10"}]
    for role in ("staff", "supervisor"):
        assert client.get("/api/staff/5/payslips/2026-10.pdf?inline=1", headers=auth(role)).status_code == 403
    assert len(state.audit) == 2


# ---- #85 P1: own shifts, missing documents, chat source tag -----------------------------------

def test_view_own_shifts_is_held_by_every_role():
    assert ps.VIEW_OWN_SHIFTS == "view_own_shifts"
    for role in ps.APPLICATION_ROLES:
        assert ps.VIEW_OWN_SHIFTS in ps.permissions_for_role(role)


def test_own_shifts_requires_authentication(client):
    assert client.get("/api/me/shifts?from=2026-10-01&to=2026-10-31").status_code == 401


@pytest.mark.parametrize("role,uid,hours,count", [("staff", 9, "14.50", 2), ("supervisor", 8, "0.00", 0), ("manager", 1, "8.00", 1)])
def test_own_shifts_return_only_the_session_users_rows(client, role, uid, hours, count):
    response = client.get("/api/me/shifts?from=2026-10-01&to=2026-10-31&user_id=5&id=5", headers=auth(role))  # ids are ignored
    body = response.get_json()
    assert response.status_code == 200 and body["from"] == "2026-10-01" and body["to"] == "2026-10-31"
    assert body["total_hours"] == hours and len(body["shifts"]) == count
    role_name = {9: "Waiter", 8: "Supervisor", 1: "Owner"}[uid]
    assert all(s["job_role"] == role_name for s in body["shifts"])
    text = response.get_data(as_text=True)
    assert "example.invalid" not in text and "Pat Pizza" not in text and "user_id" not in text
    for shift in body["shifts"]:
        assert set(shift) == {"date", "start", "end", "hours", "job_role", "holiday_approved"}


def test_own_shift_details_and_period_bounds(client):
    body = client.get("/api/me/shifts?from=2026-10-04&to=2026-11-02", headers=auth("staff")).get_json()
    assert body["shifts"] == [
        {"date": "2026-10-04", "start": "17:00", "end": "23:00", "hours": "6.00", "job_role": "Waiter", "holiday_approved": False},
        {"date": "2026-11-02", "start": "09:00", "end": "12:20", "hours": "3.33", "job_role": "Waiter", "holiday_approved": False}]
    assert body["total_hours"] == "9.33"
    empty = client.get("/api/me/shifts?from=2026-01-01&to=2026-01-31", headers=auth("staff")).get_json()
    assert empty["shifts"] == [] and empty["total_hours"] == "0.00"


@pytest.mark.parametrize("query", ["", "?from=2026-10-01", "?to=2026-10-31", "?from=2026-10-31&to=2026-10-01",
                                   "?from=2026-1-1&to=2026-10-31", "?from=x&to=y", "?from=2026-01-01&to=2026-12-31",
                                   "?from=2026-02-30&to=2026-03-01", "?from=2026-10-01&to=2027-01-02"])
@pytest.mark.parametrize("role", ["staff", "supervisor", "manager"])
def test_own_shifts_validate_the_period(client, role, query):
    response = client.get("/api/me/shifts" + query, headers=auth(role))
    assert response.status_code == 400 and response.get_json()["error"]["code"] == "INVALID_STAFF_FIELDS"


def test_own_shifts_allow_93_days_and_refuse_suspended_accounts(client):
    assert client.get("/api/me/shifts?from=2026-10-01&to=2026-12-31", headers=auth("staff")).status_code == 200  # 92 days
    assert client.get("/api/me/shifts?from=2026-10-01&to=2027-01-01", headers=auth("staff")).status_code == 200  # 93 days
    assert client.get("/api/me/shifts?from=2026-10-01&to=2026-12-31", headers=auth("suspended")).status_code == 403


def test_own_shifts_is_get_only_and_has_no_id_route(client):
    assert client.post("/api/me/shifts?from=2026-10-01&to=2026-10-31", headers=auth("staff")).status_code == 405
    assert client.get("/api/me/shifts/5?from=2026-10-01&to=2026-10-31", headers=auth("staff")).status_code == 404


@pytest.mark.parametrize("role,expected", [
    ("staff", ["right_to_work", "tax_number", "cv"]),
    ("supervisor", ["passport", "right_to_work", "tax_number", "cv"]),
    ("manager", ["passport", "right_to_work", "tax_number", "cv"])])
def test_own_documents_list_the_callers_missing_required_documents(client, role, expected):
    body = client.get("/api/me/documents?user_id=5", headers=auth(role)).get_json()
    assert body["missing_documents"] == expected


def test_missing_documents_follow_the_management_rule(client, state):
    from app.services.staff_service import REQUIRED_DOCUMENT_TYPES, completeness_flags
    body = client.get("/api/me/documents", headers=auth("supervisor")).get_json()
    assert body["missing_documents"] == list(REQUIRED_DOCUMENT_TYPES)
    for doc_type in ("right_to_work", "tax_number", "cv"):
        state.documents["x-" + doc_type] = dict(state.documents[DOC_OWN], id="x-" + doc_type, doc_type=doc_type)
    assert client.get("/api/me/documents", headers=auth("staff")).get_json()["missing_documents"] == []
    stored = {d["doc_type"] for d in state.documents.values() if d["user_id"] == 9 and d["state"] == "stored"}
    assert completeness_flags(True, stored)["missing_documents"] == []  # a superseded cv alone would not count


def test_chat_source_is_tagged_on_management_payslip_downloads_and_views(client, state):
    assert client.get("/api/staff/5/payslips/2026-10.pdf?source=chat", headers=auth("manager")).status_code == 200
    assert client.get("/api/staff/5/payslips/2026-10.pdf?inline=1&source=chat", headers=auth("manager")).status_code == 200
    assert client.get("/api/staff/5/payslips/2026-10.pdf", headers=auth("manager")).status_code == 200
    assert [a["metadata"] for a in state.audit] == [
        {"month": "2026-10", "source": "chat"}, {"month": "2026-10", "mode": "view", "source": "chat"}, {"month": "2026-10"}]


def test_invalid_chat_source_is_400_and_audits_nothing(client, state):
    for value in ("web", "", "CHAT"):
        response = client.get("/api/staff/5/payslips/2026-10.pdf?source=" + value, headers=auth("manager"))
        assert response.status_code == 400 and response.get_json()["error"]["fields"]["source"]
    assert state.audit == []


@pytest.mark.parametrize("role", ["staff", "supervisor"])
def test_source_tag_does_not_open_management_payslips_and_own_views_stay_unaudited(client, state, role):
    assert client.get("/api/staff/5/payslips/2026-10.pdf?source=chat", headers=auth(role)).status_code == 403
    assert client.get("/api/me/payslips/2026-10.pdf?source=chat", headers=auth("staff")).status_code == 200
    assert state.audit == []


def test_audit_schema_allows_only_the_chat_source():
    assert events.build_audit_metadata(events.STAFF_PAYSLIP_VIEWED, month="2026-10", source="chat") == {"month": "2026-10", "source": "chat"}
    assert events.build_audit_metadata(events.STAFF_PAYSLIP_VIEWED, month="2026-10", source=None) == {"month": "2026-10"}
    with pytest.raises(ValueError):
        events.build_audit_metadata(events.STAFF_PAYSLIP_VIEWED, month="2026-10", source="other")
    with pytest.raises(ValueError):
        events.build_audit_metadata(events.STAFF_DOCUMENT_URL_ISSUED, document_id=DOC_OWN, doc_type="cv", expires_in=60, source="chat")


# ---- #88 holiday flag -------------------------------------------------------------------------

def test_approved_holiday_flags_shifts_without_changing_them(client, state):
    state.holidays = [(9, date(2026, 10, 4), date(2026, 10, 6))]
    before = [dict(r) for r in state.shifts]
    own = client.get("/api/me/shifts?from=2026-10-01&to=2026-11-30", headers=auth("staff")).get_json()["shifts"]
    assert [(s["date"], s["holiday_approved"]) for s in own] == [("2026-10-03", False), ("2026-10-04", True), ("2026-11-02", False)]
    overview = client.get("/api/staff/shifts?from=2026-10-01&to=2026-10-31", headers=auth("manager")).get_json()["staff"]
    flags = {p["id"]: [s["holiday_approved"] for s in p["shifts"]] for p in overview}
    assert flags[9] == [False, True] and flags[5] == [False]  # another user's shift is never flagged
    assert state.shifts == before
