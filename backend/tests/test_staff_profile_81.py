"""#81 P3: staff profile and document services and APIs.

Synthetic data only. The database is an in-memory fake with snapshot
rollback; the storage bucket is a fake client. No real credential or record.
"""
import copy
import inspect
import json
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from sqlalchemy.exc import IntegrityError

from app import create_app
from app.services import permission_service as ps
from app.services import staff_document_service as docs
from app.services import staff_profile_service as profiles
from app.services import staff_retention as retention
from app.services import staff_service
from app.services import document_storage_service as storage
from app.services import staff_profile_validation as pv
from app.services.staff_validation_service import StaffValidationError
from app.services.staffing_calculation_service import calculate_staffing, effective_hourly_rate, find_costing_role
from app.utils import file_validation as fv

NOW = datetime(2026, 12, 1, 10, 0, 0, 123456, tzinfo=timezone.utc)
PASSPORT = "TEST000042"
DOC_UUID = "0f8fad5b-d9cb-469f-a165-70867728950e"
PDF = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"

CATALOGUE_ROWS = [  # id, role_name, branch, area, access_level
    (index + 1, name, branch, area, access)
    for index, (name, branch, area, access) in enumerate(ps.JOB_ROLE_CATALOGUE)]
ROLE_ID = {name: rid for rid, name, *_ in CATALOGUE_ROWS}


def _roles():
    return {rid: {"id": rid, "role_name": name, "department": branch, "branch": branch, "area": area,
                  "access_level": access, "is_active": True} for rid, name, branch, area, access in CATALOGUE_ROWS}


def _payload(**changes):
    body = {"given_name": "Sam", "family_name": "Cook", "email": "sam.cook@example.invalid",
            "password": "a long private password", "password_confirmation": "a long private password",
            "staff_role_id": ROLE_ID["Waiter"], "date_of_birth": "1995-04-12", "passport_number": PASSPORT,
            "address_line1": "1 Example Street", "city": "Testville", "postcode": "sw1a1aa",
            "start_date": "2026-12-15", "salary_type": "hourly", "salary_amount": "13.25",
            "probation_months": 3}
    body.update(changes)
    return body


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


class State:
    def __init__(self):
        self.users = {
            1: {"id": 1, "role": "manager", "status": "active", "staff_role_id": ROLE_ID["Owner"], "updated_at": NOW,
                "full_name": "Olive Owner", "email": "owner@example.invalid"},
            2: {"id": 2, "role": "staff", "status": "active", "staff_role_id": ROLE_ID["Waiter"], "updated_at": NOW,
                "full_name": "Wendy Waiter", "email": "wendy@example.invalid"},
            3: {"id": 3, "role": "manager", "status": "active", "staff_role_id": ROLE_ID["Head Chef"], "updated_at": NOW,
                "full_name": "Harry Chef", "email": "harry@example.invalid"},
        }
        self.profiles, self.documents, self.audit = {}, {}, []
        self.roles, self.next_id = _roles(), 10


class FakeDB:
    """Minimal in-memory SQL stand-in: dispatches on statement text."""

    def __init__(self, state, fail_on=None, fail_audit=False):
        self.state, self.fail_on, self.fail_audit = state, fail_on, fail_audit
        self.snapshot = copy.deepcopy(vars(state))
        self.commits = self.rollbacks = 0
        self.statements = []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def commit(self):
        self.commits += 1
        self.snapshot = copy.deepcopy(vars(self.state))

    def rollback(self):
        self.rollbacks += 1
        self.state.__dict__.update(copy.deepcopy(self.snapshot))

    def execute(self, query, params=None):
        sql, p, s = " ".join(str(query).split()), params or {}, self.state
        self.statements.append((sql, p))
        if self.fail_on and self.fail_on in sql:
            raise RuntimeError("simulated database failure")
        if "pg_advisory_xact_lock" in sql:
            return Result()
        if "INSERT INTO public.staff_account_audit" in sql:
            if self.fail_audit:
                raise RuntimeError("audit unavailable")
            s.audit.append({"actor": p["actor"], "target": p["target"], "action": p["action"],
                            "metadata": json.loads(p["metadata"])})
            return Result()
        if "SELECT id,role,status FROM public.users WHERE id=:id FOR SHARE" in sql:
            user = s.users.get(p["id"])
            return Result([{k: user[k] for k in ("id", "role", "status")}] if user else [])
        if "SELECT id,role,status FROM public.users WHERE id=:id FOR UPDATE" in sql:
            user = s.users.get(p["id"])
            return Result([{k: user[k] for k in ("id", "role", "status")}] if user else [])
        if sql.startswith("UPDATE public.users SET status='active'"):
            user = s.users[p["id"]]
            if user["status"] == "invited":
                user.update(status="active", activated=True,
                            updated_at=user["updated_at"].replace(microsecond=user["updated_at"].microsecond + 1))
            return Result()
        if sql.startswith("UPDATE public.users SET status"):
            s.users[p["id"]]["status"] = p["status"]
            return Result()
        if sql.startswith("SELECT 1 FROM public.staff_account_audit"):
            hit = any(a["target"] == p["id"] and a["action"] == "staff_registered" for a in s.audit)
            return Result([(1,)] if hit else [])
        if sql.startswith("SELECT doc_type FROM public.staff_documents"):
            return Result([(d["doc_type"],) for d in s.documents.values() if d["user_id"] == p["id"] and d["state"] == "stored"])
        if sql.startswith("SELECT start_date FROM public.staff_profiles"):
            return Result(scalar=(s.profiles.get(p["id"]) or {}).get("start_date"))
        if "FROM public.staff_roles WHERE id=:id" in sql:
            row = s.roles.get(p["id"])
            return Result([dict(row)] if row else [])
        if "count(*) FROM public.users WHERE role='manager'" in sql:
            return Result(scalar=sum(1 for u in s.users.values() if u["role"] == "manager" and u["status"] == "active"))
        if sql.startswith("INSERT INTO public.users"):
            if any(u["email"] == p["email"] for u in s.users.values()):
                raise IntegrityError("insert", {}, Exception("duplicate key users_email"))
            s.next_id += 1
            s.users[s.next_id] = {"id": s.next_id, "role": p["role"], "status": "invited" if "'invited'" in sql else "active", "staff_role_id": p["staff_role"],
                                  "updated_at": NOW, "full_name": p["name"], "email": p["email"],
                                  "password_hash": p["password"]}
            return Result([(s.next_id,)])
        if sql.startswith("INSERT INTO public.staff_profiles"):
            s.profiles[p["user_id"]] = {k: v for k, v in p.items() if k not in ("user_id", "actor")}
            s.profiles[p["user_id"]]["employment_end_date"] = None
            return Result()
        if "SELECT id,role,status,staff_role_id,updated_at FROM public.users WHERE id=:id FOR UPDATE" in sql:
            user = s.users.get(p["id"])
            return Result([dict(user)] if user else [])
        if "FROM public.staff_profiles WHERE user_id=:id" in sql and sql.startswith("SELECT given_name"):
            row = s.profiles.get(p["id"])
            return Result([dict(row)] if row else [])
        if sql.startswith("SELECT 1 FROM public.staff_profiles"):
            return Result([(1,)] if p["id"] in s.profiles else [])
        if sql.startswith("UPDATE public.staff_profiles SET given_name") or (
                sql.startswith("UPDATE public.staff_profiles SET") and "employment_end_date" not in sql):
            s.profiles[p["id"]].update({k: v for k, v in p.items() if k in profiles.PROFILE_COLUMNS})
            return Result()
        if sql.startswith("UPDATE public.users SET full_name"):
            user = s.users[p["id"]]
            user.update(full_name=p["name"], staff_role_id=p["staff_role"], role=p["role"],
                        updated_at=user["updated_at"].replace(microsecond=user["updated_at"].microsecond + 1))
            return Result()
        if "FROM public.users u LEFT JOIN public.staff_roles sr" in sql:
            user = s.users.get(p["id"])
            if not user:
                return Result()
            role = s.roles.get(user["staff_role_id"], {})
            return Result([{"id": user["id"], "full_name": user["full_name"], "email": user["email"], "role": user["role"],
                            "status": user["status"], "staff_role_id": user["staff_role_id"],
                            "staff_role_name": role.get("role_name"), "department": role.get("department"),
                            "updated_at": user["updated_at"]}])
        if sql.startswith("SELECT user_id FROM public.staff_profiles"):
            return Result([(uid,) for uid in s.profiles])
        if sql.startswith("SELECT user_id,doc_type FROM public.staff_documents"):
            return Result([(d["user_id"], d["doc_type"]) for d in s.documents.values() if d["state"] == "stored"])
        if sql.startswith("SELECT id FROM public.users WHERE id=:id FOR UPDATE") or sql.startswith("SELECT 1 FROM public.users WHERE id=:id"):
            return Result([(p["id"],)] if p["id"] in s.users else [])
        if sql.startswith("SELECT id FROM public.staff_documents"):
            for d in s.documents.values():
                if d["user_id"] == p["id"] and d["doc_type"] == p["doc_type"] and d["state"] == "stored":
                    return Result([{"id": d["id"]}])
            return Result()
        if sql.startswith("SELECT employment_end_date FROM public.staff_profiles"):
            return Result(scalar=(s.profiles.get(p["id"]) or {}).get("employment_end_date"))
        if sql.startswith("UPDATE public.staff_documents SET state='superseded'"):
            s.documents[p["id"]]["state"] = "superseded"
            return Result()
        if sql.startswith("INSERT INTO public.staff_documents"):
            s.documents[p["id"]] = {"id": p["id"], "user_id": p["user_id"], "doc_type": p["doc_type"], "state": "stored",
                                    "storage_key": p["key"], "content_type": p["content_type"], "size_bytes": p["size"],
                                    "original_filename": p["filename"], "uploaded_at": NOW,
                                    "retention_until": p["retention"]}
            return Result()
        if sql.startswith("SELECT id,doc_type,state,content_type,size_bytes,uploaded_at FROM public.staff_documents WHERE id=:id"):
            return Result([dict(s.documents[p["id"]])])
        if sql.startswith("SELECT id,doc_type,state,content_type,size_bytes,uploaded_at FROM public.staff_documents WHERE user_id"):
            rows = [dict(d) for d in s.documents.values() if d["user_id"] == p["id"] and d["state"] in ("stored", "superseded")]
            return Result(sorted(rows, key=lambda r: r["doc_type"]))
        if sql.startswith("SELECT id,doc_type,content_type,storage_key FROM public.staff_documents"):
            d = s.documents.get(p["id"])
            ok = d and d["user_id"] == p["user_id"] and d["state"] == "stored"
            return Result([dict(d)] if ok else [])
        return Result()


class FakeStorage:
    def __init__(self, fail_upload=False):
        self.objects, self.deleted, self.fail_upload, self.signed = {}, [], fail_upload, []

    def upload(self, key, data, content_type):
        if self.fail_upload:
            raise storage.DocumentStorageError()
        self.objects[key] = (bytes(data), content_type)

    def delete(self, keys):
        self.deleted.extend(keys)
        for key in keys:
            self.objects.pop(key, None)

    def create_signed_url(self, key, download_name="document"):
        self.signed.append((key, download_name))
        return {"url": "https://files.example.invalid/signed?token=SECRET-TOKEN", "expires_in": 60}


@pytest.fixture
def state():
    return State()


@pytest.fixture
def db(monkeypatch, state):
    holder = {"fail_on": None, "fail_audit": False, "last": None, "sessions": []}

    def factory():
        holder["last"] = FakeDB(state, holder["fail_on"], holder["fail_audit"])
        holder["sessions"].append(holder["last"])
        return holder["last"]

    for module in (profiles, docs, staff_service):
        monkeypatch.setattr(module, "SessionLocal", factory)
    return holder


@pytest.fixture
def bucket(monkeypatch):
    fake = FakeStorage()
    monkeypatch.setattr(docs, "get_storage_client", lambda: fake)
    return fake


def _create(**changes):
    return profiles.create_staff_with_profile(pv.validate_staff_creation(_payload(**changes), today=date(2026, 12, 1)), 1)


# ---- validation ----------------------------------------------------------------

@pytest.mark.parametrize("field", pv.REQUIRED_PROFILE_FIELDS + ("email", "password", "staff_role_id"))
def test_creation_requires_every_mandatory_field(field):
    body = _payload()
    del body[field]
    with pytest.raises(StaffValidationError) as error:
        pv.validate_staff_creation(body, today=date(2026, 12, 1))
    assert field in error.value.fields


@pytest.mark.parametrize("field,value", [
    ("given_name", ""), ("given_name", "S4m"), ("given_name", "x" * 101), ("given_name", 7), ("family_name", "a‮b"),
    ("date_of_birth", "12/04/1995"), ("date_of_birth", "2026-12-01"), ("date_of_birth", "1899-01-01"),
    ("date_of_birth", "1995-02-30"), ("passport_number", "AB1"), ("passport_number", "AB-12345"),
    ("address_line1", ""), ("address_line1", "x" * 201), ("city", " "), ("postcode", "??"), ("country", "GBR"),
    ("start_date", "1999-12-31"), ("start_date", "2030-01-01"), ("salary_type", "weekly"), ("salary_amount", 0),
    ("salary_amount", "-3"), ("salary_amount", "12.345"), ("salary_amount", "abc"), ("salary_amount", True),
    ("probation_months", 13), ("probation_months", -1), ("probation_months", 1.5), ("probation_months", True),
])
def test_creation_rejects_invalid_values_without_echoing_them(field, value):
    with pytest.raises(StaffValidationError) as error:
        pv.validate_staff_creation(_payload(**{field: value}), today=date(2026, 12, 1))
    assert field in error.value.fields
    assert "Traceback" not in json.dumps(error.value.fields)
    if isinstance(value, str) and len(value) > 3:
        assert value not in json.dumps(error.value.fields)


def test_creation_normalises_and_keeps_address_line2_optional():
    values = pv.validate_staff_creation(_payload(passport_number="te st 000042", given_name="Mary-Ann"), today=date(2026, 12, 1))
    assert values["passport_number"] == "TEST000042" and values["postcode"] == "SW1A 1AA"
    assert values["salary_amount"] == Decimal("13.25") and values["country"] == "GB"
    assert "address_line2" not in values and values["email"] == "sam.cook@example.invalid"


def test_management_requires_fixed_salary_and_minimum_age():
    owner = {"branch": "Management"}
    profile = {"salary_type": "hourly", "date_of_birth": date(2000, 1, 1), "start_date": date(2026, 12, 1)}
    with pytest.raises(StaffValidationError) as error:
        pv.check_profile_consistency(profile, owner)
    assert "salary_type" in error.value.fields
    pv.check_profile_consistency({**profile, "salary_type": "fixed"}, owner)
    young = {"salary_type": "hourly", "date_of_birth": date(2011, 12, 2), "start_date": date(2026, 12, 1)}
    with pytest.raises(StaffValidationError) as error:
        pv.check_profile_consistency(young, {"branch": "Kitchen"})
    assert "start_date" in error.value.fields
    pv.check_profile_consistency({**young, "date_of_birth": date(2010, 12, 1)}, {"branch": "Kitchen"})


def test_edit_and_completion_need_the_review_version():
    with pytest.raises(StaffValidationError) as error:
        pv.validate_profile_edit({"given_name": "Sam"})
    assert pv.VERSION_FIELD in error.value.fields
    with pytest.raises(StaffValidationError):
        pv.validate_profile_edit({"expected_updated_at": "2026-12-01T10:00:00+00:00"})
    values, version = pv.validate_profile_edit({"given_name": "Sam", "expected_updated_at": NOW.isoformat()})
    assert values == {"given_name": "Sam"} and version == NOW


# ---- create, rollback and duplicate -----------------------------------------------

def test_create_writes_user_profile_and_audit_in_one_transaction(state, db):
    result = _create()
    staff = result["staff"]
    session = db["last"]
    assert session.commits == 1 and session.rollbacks == 0
    user = state.users[staff["id"]]
    assert user["role"] == "staff" and user["full_name"] == "Sam Cook" and user["password_hash"] != "a long private password"
    assert user["status"] == "invited" and staff["status"] == "invited"  # pending until the four documents are stored
    assert state.profiles[staff["id"]]["passport_number"] == PASSPORT and state.profiles[staff["id"]]["postcode"] == "SW1A 1AA"
    actions = [a["action"] for a in state.audit]
    assert actions == ["staff_registered", "staff_profile_created"]
    assert "fields" in state.audit[1]["metadata"] and PASSPORT not in json.dumps(state.audit)
    assert staff["profile_incomplete"] is True and staff["contract_outstanding"] is True
    assert staff["missing_documents"] == ["passport", "right_to_work", "tax_number", "cv"]


def test_create_response_masks_sensitive_values_and_has_no_secret(state, db):
    text = json.dumps(_create(), default=str)
    for secret in (PASSPORT, "1995-04-12", "1 Example Street", "13.25", "a long private password", "password_hash"):
        assert secret not in text
    assert "****042" in text and "SW1A ***" in text


@pytest.mark.parametrize("name,rid", sorted(ROLE_ID.items()))
def test_access_is_derived_from_the_job_role_for_all_15_roles(state, db, name, rid):
    management = name in {"Owner", "Restaurant Manager", "Bar Manager", "Head Chef"}
    body = {"staff_role_id": rid, "email": f"{rid}@example.invalid"}
    if management:
        body.update(salary_type="fixed", salary_amount="42000")
    staff = _create(**body)["staff"]
    expected = dict((n, a) for n, _b, _ar, a in ps.JOB_ROLE_CATALOGUE)[name]
    assert staff["role"] == expected == state.users[staff["id"]]["role"]


def test_any_management_actor_can_grant_owner_but_others_cannot_create(state, db):
    values = pv.validate_staff_creation(_payload(staff_role_id=ROLE_ID["Owner"], salary_type="fixed", salary_amount="60000"),
                                        today=date(2026, 12, 1))
    assert profiles.create_staff_with_profile(values, 3)["staff"]["role"] == "manager"  # Head Chef grants Owner
    for outsider in (2,):
        with pytest.raises(profiles.StaffForbidden):
            profiles.create_staff_with_profile({**values, "email": "other@example.invalid"}, outsider)


def test_create_rolls_back_everything_when_the_profile_insert_fails(state, db):
    db["fail_on"] = "INSERT INTO public.staff_profiles"
    before = set(state.users)
    with pytest.raises(RuntimeError):
        _create()
    assert set(state.users) == before and not state.profiles and not state.audit
    assert db["last"].rollbacks == 1 and db["last"].commits == 0


def test_create_rolls_back_when_the_audit_write_fails(state, db):
    db["fail_audit"] = True
    with pytest.raises(RuntimeError):
        _create()
    assert db["last"].commits == 0 and len(state.users) == 3 and not state.profiles


def test_duplicate_email_is_reported_and_writes_nothing(state, db):
    with pytest.raises(staff_service.DuplicateStaff):
        _create(email="owner@example.invalid")
    assert not state.profiles and db["last"].commits == 0


def test_invite_staff_uses_the_profile_flow_and_never_application_role(state, db, monkeypatch):
    monkeypatch.setattr(staff_service, "create_account_token", lambda *_a, **_k: ("RAW-TOKEN", "2026-12-02T00:00:00+00:00"))
    values = pv.validate_staff_creation(_payload(), today=date(2026, 12, 1))
    values.pop("password")  # the invitation carries no password
    result = staff_service.invite_staff({**values, "application_role": "manager"}, 1)
    uid = result["staff"]["id"]
    assert state.users[uid]["role"] == "staff" and state.users[uid]["status"] == "invited"  # derived, not supplied
    assert state.profiles[uid]["passport_number"] == PASSPORT
    assert result["activation_link"].endswith("/activate-account?token=RAW-TOKEN")
    code = [line for line in inspect.getsource(staff_service.invite_staff).splitlines() if not line.strip().startswith("#")]
    assert "values[\"application_role\"]" not in "\n".join(code)
    assert PASSPORT not in json.dumps(state.audit)
    assert [a["action"] for a in state.audit] == ["staff_registered", "staff_profile_created"]  # no extra invitation event


def test_invite_staff_rejects_an_unauthorised_actor_and_writes_nothing(state, db, monkeypatch):
    monkeypatch.setattr(staff_service, "create_account_token", lambda *_a, **_k: ("RAW-TOKEN", None))
    values = pv.validate_staff_creation(_payload(), today=date(2026, 12, 1))
    with pytest.raises(profiles.StaffForbidden):
        staff_service.invite_staff(values, 2)
    assert not state.profiles and len(state.users) == 3 and db["last"].commits == 0


def test_unknown_or_inconsistent_job_role_is_rejected(state, db):
    state.roles[99] = {**state.roles[ROLE_ID["Waiter"]], "id": 99, "access_level": "manager"}
    with pytest.raises(StaffValidationError) as error:
        _create(staff_role_id=99)
    assert "staff_role_id" in error.value.fields
    with pytest.raises(StaffValidationError):
        _create(staff_role_id=12345)
    state.roles[ROLE_ID["Waiter"]]["is_active"] = False
    with pytest.raises(StaffValidationError):
        _create()


# ---- edit, stale edit, complete-profile ---------------------------------------------

def _created_id(state, db):
    return _create()["staff"]["id"]


def test_edit_updates_user_and_profile_together_and_audits_names_only(state, db):
    uid = _created_id(state, db)
    state.audit.clear()
    version = state.users[uid]["updated_at"]
    values, _ = pv.validate_profile_edit({"given_name": "Samantha", "city": "Newtown", "staff_role_id": ROLE_ID["Supervisor"],
                                          "expected_updated_at": version.isoformat()}, today=date(2026, 12, 1))
    staff = profiles.update_staff_profile(uid, values, version, 1)["staff"]
    assert state.users[uid]["full_name"] == "Samantha Cook" and state.users[uid]["role"] == "supervisor"
    assert state.profiles[uid]["city"] == "Newtown"
    assert staff["row_version"] != version.isoformat()
    event = state.audit[-1]
    assert event["action"] == "staff_profile_updated"
    assert set(event["metadata"]["fields"]) == {"given_name", "city", "staff_role_id", "full_name"}
    assert "Newtown" not in json.dumps(state.audit)


def test_stale_edit_is_refused_and_writes_nothing(state, db):
    uid = _created_id(state, db)
    stale = datetime(2026, 11, 30, tzinfo=timezone.utc)
    with pytest.raises(staff_service.StaleStaff):
        profiles.update_staff_profile(uid, {"city": "Elsewhere"}, stale, 1)
    assert state.profiles[uid]["city"] == "Testville" and db["last"].commits == 0


def test_edit_revalidates_the_merged_profile(state, db):
    uid = _created_id(state, db)
    version = state.users[uid]["updated_at"]
    with pytest.raises(StaffValidationError) as error:  # Management needs fixed salary, profile is hourly
        profiles.update_staff_profile(uid, {"staff_role_id": ROLE_ID["Head Chef"]}, version, 1)
    assert "salary_type" in error.value.fields
    with pytest.raises(StaffValidationError) as error:
        profiles.update_staff_profile(uid, {"date_of_birth": date(2015, 1, 1)}, version, 1)
    assert "start_date" in error.value.fields
    assert state.users[uid]["role"] == "staff" and db["last"].commits == 0


def test_last_active_manager_cannot_be_demoted(state, db):
    state.users[3]["status"] = "suspended"
    state.profiles[1] = {"given_name": "Olive", "family_name": "Owner", "date_of_birth": date(1980, 1, 1),
                         "passport_number": "TEST000001", "address_line1": "1 A St", "address_line2": None, "city": "T",
                         "postcode": "SW1A 1AA", "country": "GB", "start_date": date(2020, 1, 1), "salary_type": "fixed",
                         "salary_amount": Decimal("60000.00"), "probation_months": 0, "employment_end_date": None}
    with pytest.raises(staff_service.StaffConflict, match="last active manager"):
        profiles.update_staff_profile(1, {"staff_role_id": ROLE_ID["Waiter"], "salary_type": "hourly",
                                          "salary_amount": Decimal("13.25")}, NOW, 1)
    assert state.users[1]["role"] == "manager"
    state.users[3]["status"] = "active"  # a second manager exists: the change is allowed
    profiles.update_staff_profile(1, {"staff_role_id": ROLE_ID["Waiter"], "salary_type": "hourly",
                                      "salary_amount": Decimal("13.25")}, NOW, 1)
    assert state.users[1]["role"] == "staff"


def test_complete_profile_for_an_existing_account(state, db):
    values, version = pv.validate_profile_completion(
        {**_payload(), "expected_updated_at": NOW.isoformat()}, today=date(2026, 12, 1))
    staff = profiles.complete_staff_profile(2, values, version, 1)["staff"]
    assert staff["profile"]["passport_number"] == "****042" and 2 in state.profiles
    assert state.audit[-1]["action"] == "staff_profile_created"
    with pytest.raises(staff_service.StaffConflict, match="already has a profile"):
        profiles.complete_staff_profile(2, values, state.users[2]["updated_at"], 1)
    with pytest.raises(staff_service.StaleStaff):
        profiles.complete_staff_profile(3, values, datetime(2020, 1, 1, tzinfo=timezone.utc), 1)
    with pytest.raises(staff_service.StaffNotFound):
        profiles.complete_staff_profile(404, values, NOW, 1)


def test_complete_profile_needs_every_field_even_without_a_contract():
    body = {**_payload(), "expected_updated_at": NOW.isoformat()}
    del body["passport_number"]
    with pytest.raises(StaffValidationError) as error:
        pv.validate_profile_completion(body, today=date(2026, 12, 1))
    assert "passport_number" in error.value.fields


# ---- documents (mocked storage) -------------------------------------------------------

def _upload(uid=2, doc_type="passport", data=PDF, supersedes=None, name="scan.pdf", ctype="application/pdf"):
    validated = fv.validate_document_upload(data, ctype, name)
    return docs.store_document(uid, doc_type, data, validated, 1, supersedes)


def test_upload_stores_object_row_and_audit_without_exposing_storage_details(state, db, bucket):
    result = _upload()
    document = result["document"]
    assert set(document) == {"id", "doc_type", "state", "content_type", "size_bytes", "uploaded_at"}
    (key, (data, ctype)), = bucket.objects.items()
    assert key.startswith("documents/") and data == PDF and ctype == "application/pdf"
    assert key not in json.dumps(result) and "scan.pdf" not in json.dumps(result)
    audit = state.audit[-1]
    assert audit["action"] == "staff_document_uploaded" and audit["metadata"]["doc_type"] == "passport"
    assert key not in json.dumps(state.audit) and "scan.pdf" not in json.dumps(state.audit)
    assert db["last"].commits == 1


def test_second_upload_of_a_type_needs_an_explicit_supersede(state, db, bucket):
    first = _upload()["document"]["id"]
    with pytest.raises(docs.DocumentConflict):
        _upload()
    assert len(bucket.objects) == 1 and state.documents[first]["state"] == "stored"
    new = _upload(supersedes=first)["document"]["id"]
    assert state.documents[first]["state"] == "superseded" and state.documents[new]["state"] == "stored"
    assert [a["action"] for a in state.audit][-2:] == ["staff_document_uploaded", "staff_document_superseded"]
    assert state.audit[-1]["metadata"] == {"document_id": first, "doc_type": "passport", "replaced_by": new}
    with pytest.raises(docs.DocumentConflict):
        _upload(doc_type="cv", supersedes=new)  # nothing current of that type to replace


def test_failed_storage_upload_leaves_no_row_and_keeps_the_old_document(state, db, bucket):
    first = _upload()["document"]["id"]
    bucket.fail_upload = True
    with pytest.raises(storage.DocumentStorageError):
        _upload(supersedes=first)
    assert state.documents[first]["state"] == "stored" and len(state.documents) == 1


def test_failed_database_write_removes_the_uploaded_object(state, db, bucket):
    db["fail_on"] = "INSERT INTO public.staff_documents"
    with pytest.raises(RuntimeError):
        _upload()
    assert not bucket.objects and len(bucket.deleted) == 1 and not state.documents


def test_invalid_files_are_rejected_before_any_storage_or_database_call(db, bucket):
    for data, ctype, name in ((b"MZ\x90\x00 not a pdf", "application/pdf", "a.pdf"), (PDF, "image/png", "a.png"),
                              (PDF + b"/JavaScript", "application/pdf", "a.pdf"), (b"", "application/pdf", "a.pdf"),
                              (PDF, "application/pdf", "../a.pdf"), (PDF, "text/html", "a.html")):
        with pytest.raises(fv.FileValidationError):
            fv.validate_document_upload(data, ctype, name)
    assert not bucket.objects


def test_retention_is_stamped_on_a_document_for_an_ended_employment(state, db, bucket):
    state.profiles[2] = {"employment_end_date": date(2026, 6, 30)}
    document = _upload(doc_type="employment_contract")["document"]
    assert state.documents[document["id"]]["retention_until"] == date(2032, 6, 30)


def test_document_list_is_metadata_only_with_completeness_flags(state, db, bucket):
    for kind in ("passport", "right_to_work", "tax_number"):
        _upload(doc_type=kind)
    listing = docs.list_documents(2, 1)
    assert {d["doc_type"] for d in listing["documents"]} == {"passport", "right_to_work", "tax_number"}
    assert listing["missing_documents"] == ["cv"] and listing["contract_outstanding"] is True
    assert "url" not in json.dumps(listing) and "storage" not in json.dumps(listing)
    with pytest.raises(staff_service.StaffNotFound):
        docs.list_documents(404, 1)


def test_signed_url_is_audited_before_it_is_returned(state, db, bucket):
    document = _upload()["document"]
    issued = docs.issue_document_url(2, document["id"], 1, client=bucket)
    assert issued["expires_in"] == 60 and issued["url"].startswith("https://")
    assert bucket.signed[0][1] == "passport.pdf"
    assert state.audit[-1]["action"] == "staff_document_url_issued" and state.audit[-1]["metadata"]["expires_in"] == 60
    assert "SECRET-TOKEN" not in json.dumps(state.audit)
    state.audit.clear()
    db["fail_audit"] = True
    with pytest.raises(RuntimeError):
        docs.issue_document_url(2, document["id"], 1, client=bucket)  # no URL is returned when the audit fails


def test_signed_url_is_refused_for_missing_foreign_or_superseded_documents(state, db, bucket):
    first = _upload()["document"]["id"]
    _upload(supersedes=first)
    for target, owner in ((first, 2), (DOC_UUID, 2), (state.documents[first]["id"], 3)):
        with pytest.raises(docs.DocumentNotFound):
            docs.issue_document_url(owner, target, 1, client=bucket)


def test_document_actions_recheck_management_inside_the_service(state, db, bucket):
    document = _upload()["document"]["id"]
    bucket.objects.clear()
    state.users[1]["status"] = "suspended"  # a suspended Management actor loses access mid-session
    with pytest.raises(profiles.StaffForbidden):
        _upload(doc_type="cv")
    with pytest.raises(profiles.StaffForbidden):
        docs.list_documents(2, 1)
    with pytest.raises(profiles.StaffForbidden):
        docs.issue_document_url(2, document, 1, client=bucket)
    with pytest.raises(profiles.StaffForbidden):
        docs.list_documents(2, 2)  # a non-Management account never passes
    assert not bucket.objects


# ---- sensitive view ---------------------------------------------------------------------

def test_sensitive_view_returns_requested_fields_and_audits_names_only(state, db):
    uid = _create()["staff"]["id"]
    state.audit.clear()
    result = profiles.view_sensitive_fields(uid, ["passport_number", "date_of_birth"], 1)
    assert result["fields"] == {"date_of_birth": "1995-04-12", "passport_number": PASSPORT}
    assert state.audit == [{"actor": 1, "target": uid, "action": "staff_sensitive_viewed",
                            "metadata": {"fields": ["date_of_birth", "passport_number"]}}]
    assert PASSPORT not in json.dumps(state.audit)
    assert profiles.view_sensitive_fields(uid, ["salary_amount"], 1)["fields"] == {"salary_amount": "13.25"}


def test_sensitive_view_fails_without_audit_or_for_non_management(state, db):
    uid = _create()["staff"]["id"]
    with pytest.raises(profiles.StaffForbidden):
        profiles.view_sensitive_fields(uid, ["passport_number"], 2)
    with pytest.raises(staff_service.StaffNotFound):
        profiles.view_sensitive_fields(2, ["passport_number"], 1)
    db["fail_audit"] = True
    with pytest.raises(RuntimeError):
        profiles.view_sensitive_fields(uid, ["passport_number"], 1)


def test_no_sensitive_column_reaches_safe_select_or_auth():
    from app.services import auth_service
    banned = ("passport", "date_of_birth", "address", "postcode", "salary", "staff_profiles", "staff_documents")
    for query in (staff_service.SAFE_SELECT, auth_service.USER_QUERY):
        assert not any(word in query.lower() for word in banned)
    assert set(auth_service._safe_user({"id": 1, "full_name": "A", "email": "a@x.invalid", "role": "staff",
                                        "status": "active"})) == {"id", "full_name", "email", "role", "status", "staff_role_id",
                                                                  "staff_role", "department", "permissions", "last_login_at"}


# ---- deactivation, retention and list flags -----------------------------------------------

def test_retention_dates_follow_the_approved_periods():
    recorded = []

    class Recorder:
        def execute(self, query, params=None):
            recorded.append((" ".join(str(query).split()), params))
            return Result(scalar=date(2026, 1, 5))

    end = retention.set_retention_on_deactivation(Recorder(), 2, today=date(2028, 2, 29))
    assert end == date(2028, 2, 29)
    kept = {p["doc_type"]: p["keep"] for sql, p in recorded if "staff_documents" in sql}
    assert kept == {"passport": date(2030, 2, 28), "right_to_work": date(2030, 2, 28), "employment_contract": date(2034, 2, 28),
                    "tax_number": date(2034, 2, 28), "cv": date(2029, 2, 28)}
    assert [p["keep"] for sql, p in recorded if "staff_profiles SET" in sql] == [date(2034, 2, 28)]


def test_retention_end_date_is_never_before_the_start_date():
    class Recorder:
        def __init__(self):
            self.calls = []

        def execute(self, query, params=None):
            self.calls.append(params)
            return Result(scalar=date(2027, 3, 1))

    recorder = Recorder()
    assert retention.set_retention_on_deactivation(recorder, 2, today=date(2026, 12, 1)) == date(2027, 3, 1)


def _activate(state, uid):
    for kind in ("passport", "right_to_work", "tax_number", "cv"):
        _upload(uid=uid, doc_type=kind)
    assert state.users[uid]["status"] == "active"


def test_deactivation_sets_retention_and_reactivation_clears_it(state, db, bucket):
    uid = _create()["staff"]["id"]
    _activate(state, uid)
    db["sessions"].clear()
    staff_service.change_staff_status(uid, "inactive", 1)
    sql = [s for session in db["sessions"] for s, _p in session.statements]
    assert any("UPDATE public.staff_profiles SET employment_end_date=:end" in s for s in sql)
    assert sum("UPDATE public.staff_documents SET retention_until=:keep" in s for s in sql) == 5
    db["sessions"].clear()
    staff_service.change_staff_status(uid, "active", 1)
    sql = [s for session in db["sessions"] for s, _p in session.statements]
    assert any("employment_end_date=NULL,retention_until=NULL" in s for s in sql)
    db["sessions"].clear()
    staff_service.change_staff_status(uid, "suspended", 1)
    assert not any("retention" in s for session in db["sessions"] for s, _p in session.statements)


def test_staff_list_flags_incomplete_profiles_and_outstanding_contracts(state, db, bucket, monkeypatch):
    monkeypatch.setattr(staff_service, "SAFE_SELECT", "SELECT 1 FROM public.users u LEFT JOIN public.staff_roles sr")

    class ListDB(FakeDB):
        def execute(self, query, params=None):
            if "ORDER BY CASE u.status" in str(query):
                return Result([{"id": uid} for uid in sorted(state.users)])
            return super().execute(query, params)

    monkeypatch.setattr(staff_service, "SessionLocal", lambda: ListDB(state))
    full = _create()["staff"]["id"]
    for kind in ("passport", "right_to_work", "tax_number", "cv"):
        _upload(uid=full, doc_type=kind)
    rows = {row["id"]: row for row in staff_service.list_staff()}
    assert rows[full]["profile_incomplete"] is False and rows[full]["contract_outstanding"] is True
    assert rows[full]["missing_documents"] == []
    _upload(uid=full, doc_type="employment_contract")
    assert {row["id"]: row for row in staff_service.list_staff()}[full]["contract_outstanding"] is False
    assert rows[2]["profile_incomplete"] is True and rows[2]["has_profile"] is False
    assert rows[2]["missing_documents"] == ["passport", "right_to_work", "tax_number", "cv"]
    assert PASSPORT not in json.dumps(rows, default=str)


# ---- #81 rework: pending accounts, dates, country, roles ---------------------------------------

def _sign_in_allowed(user):
    return user["status"] == ps.STATUS_ACTIVE  # the rule authenticate_user and decode_user_token apply


def test_new_account_is_pending_and_cannot_sign_in_until_four_documents_are_stored(state, db, bucket):
    uid = _create()["staff"]["id"]
    assert not _sign_in_allowed(state.users[uid]) and not state.users[uid].get("activated")
    for kind in ("passport", "right_to_work", "tax_number"):
        assert _upload(uid=uid, doc_type=kind)["account_activated"] is False
        assert state.users[uid]["status"] == "invited"
    last = _upload(uid=uid, doc_type="cv")
    assert last["account_activated"] is True and state.users[uid]["status"] == "active"
    assert _sign_in_allowed(state.users[uid]) and state.users[uid]["activated"]
    assert db["last"].commits == 1  # document write and activation share one transaction
    assert [a["action"] for a in state.audit][-2:] == ["staff_document_uploaded", "staff_activated"]
    assert state.audit[-1]["metadata"] == {"reason": "required_documents_stored"}


def test_contract_is_not_required_for_activation_and_stays_flagged(state, db, bucket):
    uid = _create()["staff"]["id"]
    _activate(state, uid)
    detail = profiles.get_staff_detail(uid, 1)
    assert detail["status"] == "active" and detail["contract_outstanding"] is True and detail["profile_incomplete"] is False


def test_the_contract_alone_never_activates_and_a_replacement_keeps_the_account_pending(state, db, bucket):
    uid = _create()["staff"]["id"]
    contract = _upload(uid=uid, doc_type="employment_contract")
    assert contract["account_activated"] is False and state.users[uid]["status"] == "invited"
    first = _upload(uid=uid, doc_type="passport")["document"]["id"]
    _upload(uid=uid, doc_type="passport", supersedes=first)
    assert state.users[uid]["status"] == "invited"


def test_failed_activation_rolls_back_the_document_write_and_object(state, db, bucket):
    uid = _create()["staff"]["id"]
    for kind in ("passport", "right_to_work", "tax_number"):
        _upload(uid=uid, doc_type=kind)
    db["fail_on"] = "UPDATE public.users SET status='active'"
    before = len(state.documents)
    with pytest.raises(RuntimeError):
        _upload(uid=uid, doc_type="cv")
    assert len(state.documents) == before and state.users[uid]["status"] == "invited" and len(bucket.deleted) == 1


def test_link_invited_and_suspended_accounts_are_never_activated_by_documents(state, db, bucket):
    state.users[5] = {"id": 5, "role": "staff", "status": "invited", "staff_role_id": ROLE_ID["Waiter"], "updated_at": NOW,
                      "full_name": "Ina Invited", "email": "ina@example.invalid"}
    state.profiles[5] = {"start_date": date(2026, 1, 1), "employment_end_date": None}
    state.users[2]["status"] = "suspended"
    for uid in (5, 2):
        for kind in ("passport", "right_to_work", "tax_number", "cv"):
            _upload(uid=uid, doc_type=kind)
    assert state.users[5]["status"] == "invited" and state.users[2]["status"] == "suspended"


def test_complete_profile_activates_a_pending_registered_account_with_all_documents(state, db, bucket):
    for uid, email in ((6, "pat@example.invalid"), (7, "q@example.invalid")):
        state.users[uid] = {"id": uid, "role": "staff", "status": "invited", "staff_role_id": ROLE_ID["Waiter"],
                            "updated_at": NOW, "full_name": "Pat Pending", "email": email}
        state.audit.append({"actor": 1, "target": uid, "action": "staff_registered", "metadata": {}})
    for kind in ("passport", "right_to_work", "tax_number", "cv"):
        _upload(uid=6, doc_type=kind)
    assert state.users[6]["status"] == "invited"  # no profile yet
    values, version = pv.validate_profile_completion({**_payload(), "expected_updated_at": NOW.isoformat()}, today=date(2026, 12, 1))
    profiles.complete_staff_profile(6, values, version, 1)
    assert state.users[6]["status"] == "active"
    profiles.complete_staff_profile(7, values, NOW, 1)  # no documents: stays pending
    assert state.users[7]["status"] == "invited"


def test_start_date_after_employment_end_date_is_a_validation_error_not_a_database_error(state, db):
    uid = _create()["staff"]["id"]
    state.profiles[uid]["employment_end_date"] = date(2026, 12, 10)
    version = state.users[uid]["updated_at"]
    with pytest.raises(StaffValidationError) as error:
        profiles.update_staff_profile(uid, {"start_date": date(2026, 12, 20)}, version, 1)
    assert "start_date" in error.value.fields and db["last"].commits == 0
    assert state.profiles[uid]["start_date"] == date(2026, 12, 15)
    profiles.update_staff_profile(uid, {"start_date": date(2026, 12, 9)}, version, 1)
    assert state.profiles[uid]["start_date"] == date(2026, 12, 9)


def test_start_date_after_end_date_returns_400_through_the_api(client, state, db):
    uid = _create()["staff"]["id"]
    state.profiles[uid]["employment_end_date"] = date(2026, 12, 10)
    response = client.patch(f"/api/staff/{uid}", headers=_auth("manager"),
                            json={"start_date": "2026-12-20", "expected_updated_at": state.users[uid]["updated_at"].isoformat()})
    assert response.status_code == 400 and "start_date" in json.dumps(response.get_json())


def test_complete_profile_on_an_inactive_account_sets_retention_like_deactivation(state, db):
    state.users[2]["status"] = "inactive"
    values, version = pv.validate_profile_completion({**_payload(), "expected_updated_at": NOW.isoformat()}, today=date(2026, 12, 1))
    profiles.complete_staff_profile(2, values, version, 1)
    sql = [s for s, _p in db["last"].statements]
    assert any("UPDATE public.staff_profiles SET employment_end_date=:end,retention_until=:keep" in s for s in sql)
    assert sum("UPDATE public.staff_documents SET retention_until=:keep" in s for s in sql) == 5
    assert state.users[2]["status"] == "inactive"
    profiles.complete_staff_profile(3, values, NOW, 1)  # an active account is left alone
    assert not any("retention" in s for s, _p in db["last"].statements)


@pytest.mark.parametrize("empty", ["", "   ", None])
def test_empty_country_is_treated_as_omitted_and_defaults_to_gb(empty):
    assert pv.validate_staff_creation(_payload(country=empty), today=date(2026, 12, 1))["country"] == "GB"
    values, _ = pv.validate_profile_completion({**_payload(country=empty), "expected_updated_at": NOW.isoformat()},
                                               today=date(2026, 12, 1))
    assert values["country"] == "GB"
    edited, _ = pv.validate_profile_edit({"country": empty, "city": "Newtown", "expected_updated_at": NOW.isoformat()})
    assert "country" not in edited
    with pytest.raises(StaffValidationError):  # a malformed non-empty country is still rejected
        pv.validate_staff_creation(_payload(country="GBR"), today=date(2026, 12, 1))


def test_staffing_rules_and_role_list_show_management_roles_as_fixed_salary(monkeypatch):
    from app.services import staffing_rules_service as rules

    queries = []

    class Rows:
        def fetchall(self):
            return []

        def mappings(self):
            return self

        def all(self):
            return []

    class Session:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def execute(self, query, params=None):
            queries.append(" ".join(str(query).split()))
            return Rows()

    monkeypatch.setattr(rules, "SessionLocal", Session)
    monkeypatch.setattr(staff_service, "SessionLocal", Session)
    rules.get_all_staffing_rules_service()
    staff_service.list_operational_roles()
    role_queries = [q for q in queries if "staff_roles" in q]
    assert len(role_queries) == 2
    for sql in role_queries:
        assert "pay_type" in sql and "annual_salary" in sql
        assert "CASE WHEN pay_type" in sql and "THEN NULL ELSE hourly_rate END AS hourly_rate" in sql


# ---- costing ----------------------------------------------------------------------------------

LEGACY = {("Chef", "Kitchen"): {"role_name": "Chef", "department": "Kitchen", "hourly_rate": 16, "standard_shift_hours": 8},
          ("Waiter", "Floor"): {"role_name": "Waiter", "department": "Floor", "hourly_rate": 13.25, "standard_shift_hours": 8},
          ("Bartender", "Bar"): {"role_name": "Bartender", "department": "Bar", "hourly_rate": 13.5, "standard_shift_hours": 8},
          ("Supervisor", "Management"): {"role_name": "Supervisor", "department": "Management", "hourly_rate": 15,
                                         "standard_shift_hours": 8}}
RULE = [{"min_covers": 0, "max_covers": 99, "kitchen_staff": 1, "floor_staff": 1, "bar_staff": 1, "supervisor_staff": 1}]
DAY = [{"date": "2026-12-02", "predicted_total_covers": 40, "closed": False}]


def test_costing_matches_the_pm_rates_by_name_fallback_and_by_costing_key():
    expected = (16 + 13.25 + 13.5 + 15) * 8  # 57.75 per hour x 8 hours = 462.00
    by_name = calculate_staffing(DAY, RULE, LEGACY)[0]
    assert by_name["estimated_labour_cost"] == expected == 462.0 and not by_name["warnings"]
    keyed = {key: {**role, "costing_key": k} for (key, role), k in zip(LEGACY.items(),
             ("kitchen_staff", "floor_staff", "bar_staff", "supervisor_staff"))}
    renamed = {("Mains/Pass", "Kitchen"): {**keyed[("Chef", "Kitchen")], "role_name": "Mains/Pass"}, **{k: v for k, v in keyed.items() if k[0] != "Chef"}}
    by_key = calculate_staffing(DAY, RULE, renamed)[0]
    assert by_key["estimated_labour_cost"] == by_name["estimated_labour_cost"]
    assert {r["role"] for r in by_key["roles"]} >= {"Mains/Pass"}
    assert find_costing_role(renamed, "kitchen_staff")["role_name"] == "Mains/Pass"


def test_costing_key_wins_over_a_conflicting_name_and_missing_roles_warn():
    roles = {("Chef", "Kitchen"): {"role_name": "Chef", "department": "Kitchen", "hourly_rate": 1, "standard_shift_hours": 8},
             ("Mains/Pass", "Kitchen"): {"role_name": "Mains/Pass", "department": "Kitchen", "hourly_rate": 16,
                                         "standard_shift_hours": 8, "costing_key": "kitchen_staff"}}
    assert find_costing_role(roles, "kitchen_staff")["hourly_rate"] == 16
    warning = calculate_staffing(DAY, RULE, {})[0]["warnings"]
    assert {w["code"] for w in warning} == {"STAFF_ROLE_COST_MISSING"}


@pytest.mark.parametrize("salary,hourly", [(36000, 17.31), (42000, 20.19), (45000, 21.63), (60000, 28.85)])
def test_fixed_management_salary_converts_to_an_hourly_cost(salary, hourly):
    # annual salary / (52 weeks x 40 hours = 2,080 hours), rounded to pence.
    role = {"pay_type": "fixed", "annual_salary": Decimal(salary), "hourly_rate": 0}
    assert effective_hourly_rate(role) == hourly
    keyed = {("Restaurant Manager", "Management"): {"role_name": "Restaurant Manager", "department": "Management",
             "pay_type": "fixed", "annual_salary": salary, "hourly_rate": 0, "standard_shift_hours": 8,
             "costing_key": "supervisor_staff"}}
    cost = calculate_staffing(DAY, [{**RULE[0], "kitchen_staff": 0, "floor_staff": 0, "bar_staff": 0}], keyed)[0]
    assert cost["estimated_labour_cost"] == round(hourly * 8, 2)


def test_unpriceable_roles_are_not_costed_at_zero():
    assert effective_hourly_rate({"pay_type": "fixed", "annual_salary": None}) is None
    assert effective_hourly_rate({"pay_type": "fixed", "annual_salary": 0}) is None
    assert effective_hourly_rate({"hourly_rate": None}) is None
    assert effective_hourly_rate({"hourly_rate": "14.5"}) == 14.5


# ---- API contracts and role matrix ---------------------------------------------------------------

TOKENS = {"manager": {"id": 1, "role": "manager"}, "supervisor": {"id": 8, "role": "supervisor"}, "staff": {"id": 9, "role": "staff"}}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr("app.middleware.auth_middleware.decode_user_token", lambda token: {"user": TOKENS[token]})
    return create_app().test_client()


def _auth(role):
    return {"Authorization": f"Bearer {role}"}


def _routes():
    app = create_app()
    result = []
    for rule in app.url_map.iter_rules():
        if rule.endpoint.startswith("staff."):
            path = rule.rule.replace("<int:user_id>", "5").replace("<uuid:action_id>", DOC_UUID).replace("<uuid:document_id>", DOC_UUID)
            for method in sorted(rule.methods - {"HEAD", "OPTIONS"}):
                result.append((method, path))
    return result


@pytest.mark.parametrize("method,path", _routes())
def test_every_staff_and_document_endpoint_is_management_only(client, method, path):
    assert client.open(path, method=method).status_code == 401
    for role in ("supervisor", "staff"):  # Supervisor, Front of house and Kitchen access levels
        response = client.open(path, method=method, headers=_auth(role), json={})
        assert response.status_code == 403 and response.get_json()["error"]["code"] == "FORBIDDEN"


def test_job_roles_map_to_forbidden_or_allowed_access_for_all_15_roles():
    for name, branch, _area, access in ps.JOB_ROLE_CATALOGUE:
        user = {"role": access}
        allowed = branch == "Management"
        for permission in (ps.MANAGE_STAFF_ACCOUNTS, ps.MANAGE_STAFF_DOCUMENTS, ps.VIEW_STAFF_SENSITIVE_DATA):
            assert ps.has_permission(user, permission) is allowed, name


def test_upload_endpoint_validates_the_multipart_request(client, state, db, bucket):
    import io
    url, headers = "/api/staff/2/documents", _auth("manager")

    def post(data, **kwargs):
        return client.post(url, data=data, headers=headers, content_type="multipart/form-data", **kwargs)

    good = {"doc_type": "passport", "file": (io.BytesIO(PDF), "scan.pdf", "application/pdf")}
    assert post({**good, "file": (io.BytesIO(PDF), "scan.pdf", "application/pdf")}).status_code == 201
    assert client.post(url, json={"doc_type": "passport"}, headers=headers).status_code == 400
    assert post({"doc_type": "selfie", "file": (io.BytesIO(PDF), "a.pdf", "application/pdf")}).status_code == 400
    assert post({"file": (io.BytesIO(PDF), "a.pdf", "application/pdf")}).status_code == 400
    assert post({"doc_type": "cv", "extra": "x", "file": (io.BytesIO(PDF), "a.pdf", "application/pdf")}).status_code == 400
    assert post({"doc_type": "cv", "file": (io.BytesIO(PDF), "a.png", "image/png")}).get_json()["error"]["code"] == "TYPE_MISMATCH"
    assert post({"doc_type": "cv", "supersedes": "nope", "file": (io.BytesIO(PDF), "a.pdf", "application/pdf")}).status_code == 400
    conflict = post({"doc_type": "passport", "file": (io.BytesIO(PDF), "a.pdf", "application/pdf")})
    assert conflict.status_code == 409 and conflict.get_json()["error"]["code"] == "DOCUMENT_CONFLICT"
    assert len(bucket.objects) == 1


def test_upload_endpoint_returns_safe_errors_for_storage_failures(client, state, db, bucket, monkeypatch):
    import io
    bucket.fail_upload = True
    response = client.post("/api/staff/2/documents", headers=_auth("manager"), content_type="multipart/form-data",
                           data={"doc_type": "cv", "file": (io.BytesIO(PDF), "a.pdf", "application/pdf")})
    assert response.status_code == 502 and response.get_json()["error"]["code"] == "STORAGE_UNAVAILABLE"

    def unconfigured():
        raise storage.DocumentStorageNotConfigured()

    monkeypatch.setattr(docs, "get_storage_client", unconfigured)
    response = client.post("/api/staff/2/documents", headers=_auth("manager"), content_type="multipart/form-data",
                           data={"doc_type": "cv", "file": (io.BytesIO(PDF), "a.pdf", "application/pdf")})
    assert response.status_code == 503 and response.get_json()["error"]["code"] == "STORAGE_NOT_CONFIGURED"
    assert "SUPABASE" not in response.get_data(as_text=True)


def test_api_create_detail_edit_and_signed_url_round_trip(client, state, db, bucket):
    body = _payload()
    created = client.post("/api/staff/registrations", json=body, headers=_auth("manager"))
    assert created.status_code == 201 and created.headers["Cache-Control"] == "no-store"
    staff = created.get_json()["staff"]
    assert PASSPORT not in created.get_data(as_text=True) and staff["profile"]["passport_number"] == "****042"
    assert client.post("/api/staff/registrations", json=body, headers=_auth("manager")).get_json()["error"]["code"] == "DUPLICATE_EMAIL"
    detail = client.get(f"/api/staff/{staff['id']}", headers=_auth("manager"))
    assert detail.status_code == 200 and PASSPORT not in detail.get_data(as_text=True)
    stale = client.patch(f"/api/staff/{staff['id']}", headers=_auth("manager"),
                         json={"city": "Elsewhere", "expected_updated_at": "2020-01-01T00:00:00+00:00"})
    assert stale.status_code == 409 and stale.get_json()["error"]["code"] == "STALE_STAFF_EDIT"
    edit = client.patch(f"/api/staff/{staff['id']}", headers=_auth("manager"),
                        json={"city": "Newtown", "expected_updated_at": staff["row_version"]})
    assert edit.status_code == 200
    view = client.post(f"/api/staff/{staff['id']}/sensitive-view", headers=_auth("manager"), json={"fields": ["passport_number"]})
    assert view.status_code == 200 and view.get_json()["fields"] == {"passport_number": PASSPORT}
    assert client.post(f"/api/staff/{staff['id']}/sensitive-view", headers=_auth("manager"), json={"fields": ["password_hash"]}).status_code == 400
    assert client.post(f"/api/staff/{staff['id']}/sensitive-view", headers=_auth("manager"), json={"fields": []}).status_code == 400
    assert client.post(f"/api/staff/{staff['id']}/sensitive-view", headers=_auth("manager"), json={"fields": ["given_name"]}).status_code == 400
    assert client.post("/api/staff/9999/sensitive-view", headers=_auth("manager"), json={"fields": ["postcode"]}).status_code == 404


def test_api_rejects_unknown_and_legacy_fields(client, state, db):
    for extra in ({"application_role": "manager"}, {"full_name": "Sam Cook"}, {"role": "manager"}, {"is_admin": True}):
        response = client.post("/api/staff/registrations", json={**_payload(), **extra}, headers=_auth("manager"))
        assert response.status_code == 400 and response.get_json()["error"]["code"] == "INVALID_STAFF_FIELDS"
    assert len(state.users) == 3
