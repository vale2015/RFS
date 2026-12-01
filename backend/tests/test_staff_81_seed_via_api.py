"""#81: the API-based fictitious staff loader (mocked HTTP only, no network)."""

import importlib.util
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "supabase" / "seed" / "load_staff_81_via_api.py"
spec = importlib.util.spec_from_file_location("load_staff_81_via_api", SCRIPT)
seed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seed)

ROLE_NAMES = [p["role_name"] for p in seed.employees()]
ENV = {"RFS_SEED_BASE_URL": "https://app.test/", "RFS_SEED_MANAGER_EMAIL": "m@example.com",
       "RFS_SEED_MANAGER_PASSWORD": "S3cretPassw0rd!"}


class Resp:
    def __init__(self, status=200, body=None):
        self.status_code, self._body = status, body

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body


class FakeSession:
    """Behaves like the live app: roles, a staff list and registration/upload endpoints."""

    def __init__(self, existing=None, login=200, fail_upload=None, fail_register=None):
        self.calls, self.login_status = [], login
        self.fail_upload, self.fail_register = fail_upload, fail_register
        self.roles = [{"id": 100 + i, "role_name": n, "branch": "Kitchen", "pay_type": "fixed" if i % 2 else "hourly",
                       "hourly_rate": None if i % 2 else "12.50", "annual_salary": "30000.00" if i % 2 else None}
                      for i, n in enumerate(ROLE_NAMES)]
        self.staff = {e: dict(v) for e, v in (existing or {}).items()}
        self.next_id = 500

    def post(self, url, json=None, data=None, files=None, timeout=None):
        self.calls.append(("POST", url, json, data, files))
        if url.endswith("/api/auth/login"):
            return Resp(self.login_status, {"error": "bad"} if self.login_status != 200 else {"user": {}})
        if url.endswith("/staff/registrations"):
            if self.fail_register:
                return Resp(self.fail_register, {"error": {"code": "INVALID_STAFF_FIELDS"}})
            self.next_id += 1
            self.staff[json["email"]] = {"id": self.next_id, "email": json["email"], "status": "invited",
                                         "missing_documents": list(seed.REQUIRED_DOCS), "contract_outstanding": True}
            return Resp(201, {"staff": {"id": self.next_id}})
        user_id = int(url.split("/staff/")[1].split("/")[0])
        if self.fail_upload:
            return Resp(self.fail_upload, {"error": {"code": "STORAGE_NOT_CONFIGURED"}})
        row = next(r for r in self.staff.values() if r["id"] == user_id)
        doc = data["doc_type"]
        if doc == "employment_contract":
            row["contract_outstanding"] = False
        elif doc in row["missing_documents"]:
            row["missing_documents"].remove(doc)
        if not row["missing_documents"]:
            row["status"] = "active"
        return Resp(201, {"document": {}})

    def get(self, url, params=None, timeout=None):
        self.calls.append(("GET", url, params, None, None))
        if url.endswith("/staff/roles"):
            return Resp(200, {"roles": self.roles})
        return Resp(200, {"staff": list(self.staff.values())})

    def writes(self):
        return [c for c in self.calls if c[0] == "POST" and not c[1].endswith("/api/auth/login")]


def api_for(session):
    return seed.Api("https://app.test", session)


def full_row(n, uid, contract=True):
    return {"id": uid, "email": f"staff81.{n:02d}@example.invalid", "status": "active",
            "missing_documents": [], "contract_outstanding": not contract}


def test_employees_reuse_fifteen_fictitious_identities():
    people = seed.employees()
    assert len(people) == 15 and len(set(ROLE_NAMES)) == 15
    assert all(p["email"].endswith("@example.invalid") and p["postcode"] == "ZZ99 9ZZ" for p in people)
    assert people[0]["passport_number"] == "TEST000001" and people[8]["role_name"] == "Kitchen Porter"


def test_dry_run_default_makes_no_writes_and_resolves_roles():
    session, lines = FakeSession(), []
    result = seed.run(api_for(session), out=lines.append)
    assert session.writes() == [] and result["created"] == 15 and result["documents"] == 74
    assert lines[0].startswith("DRY-RUN: 15 would be created")


def test_main_is_dry_run_without_apply_flag(capsys):
    session = FakeSession()
    assert seed.main([], ENV, session) == 0
    assert session.writes() == [] and "DRY-RUN" in capsys.readouterr().out
    assert session.calls[0][1] == "https://app.test/api/auth/login"


def test_apply_creates_all_and_uploads_74_documents():
    session = FakeSession()
    result = seed.run(api_for(session), apply=True, out=lambda _: None)
    assert result["created"] == 15 and result["documents"] == 74 and len(session.staff) == 15
    registrations = [c for c in session.writes() if c[1].endswith("/registrations")]
    assert len(registrations) == 15
    for call in registrations:
        payload = call[2]
        assert payload["email"].endswith("@example.invalid") and payload["staff_role_id"] >= 100
        assert payload["password"] == payload["password_confirmation"] and len(payload["password"]) >= 12
        assert payload["salary_type"] in ("hourly", "fixed")
    uploads = [c for c in session.writes() if c[1].endswith("/documents")]
    assert all(c[4]["file"][1].startswith(b"%PDF") and b"FICTITIOUS SAMPLE" in c[4]["file"][1] for c in uploads)
    nine = next(r for r in session.staff.values() if r["email"] == "staff81.09@example.invalid")
    assert nine["contract_outstanding"] is True
    assert {r["status"] for r in result["rows"]} == {"active"}


def test_rerun_is_idempotent_and_uploads_only_missing_documents():
    session = FakeSession()
    seed.run(api_for(session), apply=True, out=lambda _: None)
    before = len(session.writes())
    again = seed.run(api_for(session), apply=True, out=lambda _: None)
    assert again["created"] == 0 and again["skipped"] == 15 and again["documents"] == 0
    assert len(session.writes()) == before

    partial = FakeSession(existing={"staff81.01@example.invalid": {
        "id": 7, "email": "staff81.01@example.invalid", "status": "invited",
        "missing_documents": ["cv", "tax_number"], "contract_outstanding": False}})
    seed.run(api_for(partial), apply=True, out=lambda _: None)
    first = [c for c in partial.writes() if c[1].endswith("/staff/7/documents")]
    assert sorted(c[3]["doc_type"] for c in first) == ["cv", "tax_number"]
    assert len([c for c in partial.writes() if c[1].endswith("/registrations")]) == 14


def test_non_example_invalid_email_is_refused():
    with pytest.raises(seed.SeedError, match="example.invalid"):
        seed.assert_fictitious("real.person@example.com")
    with pytest.raises(seed.SeedError):
        api_for(FakeSession()).register({"email": "a@example.com"})
    session = FakeSession(existing={"real@example.com": {"id": 1, "email": "real@example.com"}})
    assert seed.run(api_for(session), out=lambda _: None)["created"] == 15  # real staff ignored, never touched


def test_missing_or_ambiguous_role_stops_before_writing():
    session = FakeSession()
    session.roles = session.roles[:-1]
    with pytest.raises(seed.SeedError, match="resolved to 0"):
        seed.run(api_for(session), apply=True, out=lambda _: None)
    session = FakeSession()
    session.roles.append(dict(session.roles[0], id=999))
    with pytest.raises(seed.SeedError, match="resolved to 2"):
        seed.run(api_for(session), apply=True, out=lambda _: None)
    assert session.writes() == []


def test_environment_is_required_and_validated():
    with pytest.raises(seed.SeedError, match="RFS_SEED_MANAGER_PASSWORD"):
        seed.read_environment({**ENV, "RFS_SEED_MANAGER_PASSWORD": ""})
    with pytest.raises(seed.SeedError, match="origin"):
        seed.read_environment({**ENV, "RFS_SEED_BASE_URL": "ftp://x"})
    assert seed.read_environment(ENV)[0] == "https://app.test"


def test_login_failure_and_http_errors_stop_without_leaking(capsys):
    assert seed.main(["--apply"], ENV, FakeSession(login=401)) == 2
    err = capsys.readouterr().err
    assert "Sign-in failed with HTTP 401" in err and "S3cretPassw0rd" not in err
    assert seed.main(["--apply"], ENV, FakeSession(fail_register=400)) == 2
    assert "INVALID_STAFF_FIELDS" in capsys.readouterr().err
    session = FakeSession(fail_upload=503)
    assert seed.main(["--apply"], ENV, session) == 2
    assert len(session.writes()) == 2  # one registration, one failed upload, then stop (no retry)
    assert seed.main([], {}, FakeSession()) == 2


def test_nothing_secret_is_printed(capsys):
    session = FakeSession()
    assert seed.main(["--apply"], ENV, session) == 0
    out = capsys.readouterr()
    text = out.out + out.err
    password = next(c[2]["password"] for c in session.writes() if c[1].endswith("/registrations"))
    for secret in ("S3cretPassw0rd", "m@example.com", "app.test", password, "TEST0000", "ZZ99"):
        assert secret not in text
    assert "created, 0 skipped, 74 documents uploaded" in text
