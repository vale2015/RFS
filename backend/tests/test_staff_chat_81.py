"""#81 P5: staff-chat registration and edit on the profile and document flow (synthetic data, in-memory fakes).

State machine, replay, expiry sweep across actors, compensating clean-up, orphans, authorization and the
chat upload endpoint. No database, bucket or network is used.
"""
import copy
import io
import json
import uuid
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from flask import Flask, g
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from werkzeug.security import check_password_hash

from app.api.staff_route import staff_bp
from app.controllers import staff_chat_controller as controller
from app.services import document_storage_service as storage
from app.services import staff_chat_service as service
from app.services.staff_service import DuplicateStaff, StaffConflict, StaffNotFound
from app.services.staff_validation_service import StaffValidationError

NOW = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)
PASSWORD = "a strong initial password"
VALIDATED = SimpleNamespace(content_type="application/pdf", size_bytes=12, sha256="a" * 64, filename="scan.pdf")
REQUIRED = ("passport", "right_to_work", "tax_number", "cv")
ROLES = {
    2: {"id": 2, "role_name": "Waiter", "department": "Floor", "branch": "Front of house", "area": "Restaurant", "access_level": "staff", "is_active": True},
    5: {"id": 5, "role_name": "Owner", "department": "Management", "branch": "Management", "area": None, "access_level": "manager", "is_active": True},
}


def registration_draft(**changes):
    start = (date.today() + timedelta(days=7)).isoformat()
    draft = {"given_name": "Ann", "family_name": "Cook", "date_of_birth": "1990-04-12", "passport_number": "TEST12345",
             "address_line1": "1 Test Street", "address_line2": None, "city": "Testville", "postcode": "SW1A 1AA",
             "country": "GB", "start_date": start, "salary_type": "hourly", "salary_amount": "14.50",
             "probation_months": 3, "email": "ann.cook@example.test", "staff_role_id": 2}
    return {**draft, **changes}


class Result:
    def __init__(self, row=None, rows=None):
        self.row, self.rows = row, rows if rows is not None else []

    def mappings(self): return self
    def first(self): return self.row
    def all(self): return self.rows
    def scalar(self): return self.row


class FakeStorage:
    def __init__(self):
        self.objects, self.fail_upload, self.fail_delete = {}, False, False

    def upload(self, key, data, content_type):
        if self.fail_upload:
            raise storage.DocumentStorageError()
        self.objects[key] = data

    def delete(self, keys):
        if self.fail_delete:
            raise storage.DocumentStorageError()
        for key in keys:
            self.objects.pop(key, None)


class FakeDb:
    """A transactional in-memory stand-in for the tables the chat service touches."""

    def __init__(self):
        self.actor = {"role": "manager", "status": "active"}
        self.actions = {}
        self.users = {
            7: {"id": 7, "full_name": "Mary Manager", "email": "mary@example.test", "role": "manager", "status": "active", "staff_role_id": 5, "staff_role_name": "Owner", "updated_at": NOW},
            8: {"id": 8, "full_name": "Max Manager", "email": "max@example.test", "role": "manager", "status": "active", "staff_role_id": 5, "staff_role_name": "Owner", "updated_at": NOW},
            9: {"id": 9, "full_name": "Ann Cook", "email": "ann@example.test", "role": "staff", "status": "active", "staff_role_id": 2, "staff_role_name": "Waiter", "updated_at": NOW},
        }
        self.profiles = {9: {**{k: v for k, v in registration_draft().items() if k not in ("email", "staff_role_id")},
                             "date_of_birth": date(1990, 4, 12), "start_date": date(2026, 1, 5), "salary_amount": __import__("decimal").Decimal("14.50"),
                             "employment_end_date": None}}
        self.docs, self.audits = [], []
        self.next_user = 55
        self.fail_on = None
        self.commits = self.rollbacks = 0

    # -- transaction -------------------------------------------------------------------------
    def _state(self): return (self.actions, self.users, self.profiles, self.docs, self.audits, self.next_user)

    def __enter__(self):
        self.checkpoint = copy.deepcopy(self._state())
        return self

    def __exit__(self, *_): return False

    def commit(self):
        self.commits += 1
        self.checkpoint = copy.deepcopy(self._state())

    def rollback(self):
        """Restore the checkpoint in place so objects a test holds keep their identity."""
        self.rollbacks += 1
        actions, users, profiles, docs, audits, self.next_user = copy.deepcopy(self.checkpoint)
        for live, saved in ((self.actions, actions), (self.users, users), (self.profiles, profiles)):
            for key in set(live) - set(saved):
                del live[key]
            for key, value in saved.items():
                if isinstance(live.get(key), dict):
                    live[key].clear()
                    live[key].update(value)
                else:
                    live[key] = value
        by_id = {d["id"]: d for d in self.docs}
        restored = []
        for doc in docs:
            if doc["id"] in by_id:
                by_id[doc["id"]].clear()
                by_id[doc["id"]].update(doc)
                restored.append(by_id[doc["id"]])
            else:
                restored.append(doc)
        self.docs[:] = restored
        self.audits[:] = audits

    # -- helpers -----------------------------------------------------------------------------
    def start(self, kind="register", actor=7, target=None, state="draft", draft=None, **extra):
        action = dict(id=uuid.uuid4(), actor_user_id=actor, kind=kind, state=state, target_user_id=target, draft=draft or {},
                      before_snapshot=None, after_snapshot=None, expected_updated_at=None, revision=1, result_user_id=None,
                      result_snapshot=None, expires_at=datetime.now(timezone.utc) + timedelta(minutes=20),
                      created_at=datetime.now(timezone.utc))
        action.update(extra)
        self.actions[action["id"]] = action
        return action

    def add_doc(self, action, doc_type, state="pending", **extra):
        doc = dict(id=str(uuid.uuid4()), user_id=None, chat_action_id=action["id"] if action else None, doc_type=doc_type, state=state,
                   storage_key=storage.new_storage_key(), content_type="application/pdf", size_bytes=12, uploaded_at=NOW, deleted_at=None, retention_until=None)
        doc.update(extra)
        self.docs.append(doc)
        return doc

    def audit_actions(self): return [a["action"] for a in self.audits]
    def docs_in(self, state): return [d for d in self.docs if d["state"] == state]

    def _action_for(self, p):
        action = self.actions.get(p["id"])
        return action if action and action["actor_user_id"] == p["actor"] else None

    # -- SQL ---------------------------------------------------------------------------------
    def execute(self, query, params=None):
        sql, p = " ".join(str(query).split()), params or {}
        if self.fail_on and self.fail_on in sql:
            raise SQLAlchemyError("synthetic database failure")
        if "pg_advisory_xact_lock" in sql: return Result()
        if "SELECT role,status FROM public.users WHERE id=:id" in sql: return Result(self.actor)
        if "SELECT id,role,status FROM public.users WHERE id=:id FOR SHARE" in sql: return Result({"id": p["id"], **self.actor} if self.actor else None)
        if "SET state='expired'" in sql:
            for a in self.actions.values():
                if a["state"] in ("draft", "review") and a["expires_at"] <= datetime.now(timezone.utc):
                    a.update(state="expired", draft={}, before_snapshot=None, after_snapshot=None, expected_updated_at=None)
            return Result()
        if "FROM public.staff_chat_actions WHERE id=:id AND actor_user_id" in sql: return Result(self._action_for(p))
        if "FROM public.staff_chat_actions WHERE actor_user_id=:actor AND state IN" in sql and "ORDER BY created_at" in sql:
            live = [a for a in self.actions.values() if a["actor_user_id"] == p["actor"] and a["state"] in ("draft", "review") and a["expires_at"] > datetime.now(timezone.utc)]
            return Result(live[0] if live else None)
        if "SELECT id FROM public.staff_chat_actions WHERE actor_user_id" in sql:
            live = [a for a in self.actions.values() if a["actor_user_id"] == p["actor"] and a["state"] in ("draft", "review")]
            return Result((live[0]["id"],) if live else None)
        if "SELECT 1 FROM public.users WHERE id=:id" in sql: return Result((1,) if p["id"] in self.users else None)
        if "SELECT 1 FROM public.users WHERE lower(email)=:email" in sql:
            return Result((1,) if any(u["email"] == p["email"] for u in self.users.values()) else None)
        if "INSERT INTO public.staff_chat_actions" in sql:
            self.start(kind=p["kind"], actor=p["actor"], target=p["target"], id=p["id"], revision=0)
            return Result()
        if "SET draft=CAST(:draft" in sql:
            a = self.actions[p["id"]]
            a.update(draft=json.loads(p["draft"]), state="draft", before_snapshot=None, after_snapshot=None, expected_updated_at=None, revision=a["revision"] + 1)
            return Result()
        if "SET state='review'" in sql:
            a = self.actions[p["id"]]
            a.update(state="review", before_snapshot=json.loads(p["before"]) if p["before"] else None, after_snapshot=json.loads(p["after"]),
                     expected_updated_at=p["expected"], revision=a["revision"] + 1)
            return Result()
        if "UPDATE public.staff_chat_actions SET state='draft'" in sql:
            a = self.actions[p["id"]]
            a.update(state="draft", before_snapshot=None, after_snapshot=None, expected_updated_at=None, revision=a["revision"] + 1)
            return Result()
        if "SET state='completed'" in sql:
            self.actions[p["id"]].update(state="completed", draft={}, before_snapshot=None, after_snapshot=None, expected_updated_at=None,
                                         result_user_id=p["result"], result_snapshot=json.loads(p["snapshot"]))
            return Result()
        if "SET state='cancelled'" in sql:
            self.actions[p["id"]].update(state="cancelled", draft={}, before_snapshot=None, after_snapshot=None, expected_updated_at=None)
            return Result()
        # documents
        if "FROM public.staff_documents d LEFT JOIN public.staff_chat_actions a" in sql:
            rows = []
            for d in self.docs:
                a = self.actions.get(d["chat_action_id"])
                if d["state"] == "pending" and (a is None or a["state"] not in ("draft", "review")):
                    rows.append({**d, "actor_user_id": a["actor_user_id"] if a else None, "action_state": a["state"] if a else None})
            return Result(rows=rows)
        if "SET state='deleted',deleted_at=now()" in sql:
            for d in self.docs:
                if d["id"] == p["id"] and d["state"] == "pending":
                    d.update(state="deleted", deleted_at=NOW)
            return Result()
        if "FROM public.staff_documents WHERE chat_action_id=:id AND state='pending' ORDER BY doc_type" in sql:
            return Result(rows=[d for d in self.docs if d["chat_action_id"] == p["id"] and d["state"] == "pending"])
        if "FROM public.staff_documents WHERE chat_action_id=:a AND doc_type=:t AND state='pending' FOR UPDATE" in sql:
            old = [d for d in self.docs if d["chat_action_id"] == p["a"] and d["doc_type"] == p["t"] and d["state"] == "pending"]
            return Result(old[0] if old else None)
        if "SET chat_action_id=NULL" in sql:
            for d in self.docs:
                if d["id"] == p["id"]:
                    d["chat_action_id"] = None
            return Result()
        if "INSERT INTO public.staff_documents" in sql:
            self.docs.append(dict(id=p["id"], user_id=None, chat_action_id=p["action"], doc_type=p["doc_type"], state="pending", storage_key=p["key"],
                                  content_type=p["content_type"], size_bytes=p["size"], uploaded_at=NOW, deleted_at=None, retention_until=None))
            return Result()
        if "FROM public.staff_documents WHERE chat_action_id=:a AND state='pending' ORDER BY doc_type FOR UPDATE" in sql:
            return Result(rows=sorted((d for d in self.docs if d["chat_action_id"] == p["a"] and d["state"] == "pending"), key=lambda d: d["doc_type"]))
        if "SELECT id FROM public.staff_documents WHERE user_id=:u AND doc_type=:t AND state='stored' FOR UPDATE" in sql:
            cur = [d for d in self.docs if d["user_id"] == p["u"] and d["doc_type"] == p["t"] and d["state"] == "stored"]
            return Result(cur[0] if cur else None)
        if "SET state='superseded'" in sql:
            for d in self.docs:
                if d["id"] == p["id"]:
                    d["state"] = "superseded"
            return Result()
        if "SET state='stored',user_id=:u" in sql:
            for d in self.docs:
                if d["id"] == p["id"] and d["state"] == "pending":
                    d.update(state="stored", user_id=p["u"], retention_until=p["r"])
            return Result()
        if "SELECT doc_type FROM public.staff_documents WHERE user_id=:id AND state='stored'" in sql:
            return Result(rows=[(d["doc_type"],) for d in self.docs if d["user_id"] == p["id"] and d["state"] == "stored"])
        # roles, users, profiles
        if "FROM public.staff_roles WHERE id=:id" in sql: return Result(ROLES.get(p["id"]))
        if "SELECT count(*) FROM public.users" in sql: return Result(sum(u["role"] == "manager" and u["status"] == "active" for u in self.users.values()))
        if "SELECT id,role,status,staff_role_id,updated_at FROM public.users WHERE id=:id FOR UPDATE" in sql: return Result(self.users.get(p["id"]))
        if "SELECT id,role,status FROM public.users WHERE id=:id FOR UPDATE" in sql: return Result(self.users.get(p["id"]))
        if "LEFT JOIN public.staff_roles" in sql: return Result(self.users.get(p["id"]))
        if "SELECT employment_end_date FROM public.staff_profiles" in sql:
            return Result((self.profiles.get(p["id"]) or {}).get("employment_end_date"))
        if "SELECT 1 FROM public.staff_profiles WHERE user_id=:id" in sql: return Result((1,) if p["id"] in self.profiles else None)
        if "FROM public.staff_profiles WHERE user_id=:id" in sql and sql.startswith("SELECT given_name"): return Result(self.profiles.get(p["id"]))
        if "SELECT 1 FROM public.staff_account_audit WHERE target_user_id" in sql:
            return Result((1,) if any(a["target"] == p["id"] and a["action"] == "staff_registered" for a in self.audits) else None)
        if "INSERT INTO public.users" in sql:
            if any(u["email"] == p["email"] for u in self.users.values()):
                raise IntegrityError("insert", {}, Exception("unique conflict"))
            uid, self.next_user = self.next_user, self.next_user + 1
            role = ROLES[p["staff_role"]]
            self.users[uid] = {"id": uid, "full_name": p["name"], "email": p["email"], "role": p["role"], "status": "invited", "staff_role_id": p["staff_role"],
                               "staff_role_name": role["role_name"], "password_hash": p["password"], "updated_at": NOW}
            return Result((uid,))
        if "INSERT INTO public.staff_profiles" in sql:
            self.profiles[p["user_id"]] = {k: v for k, v in p.items() if k not in ("user_id", "actor")} | {"employment_end_date": None}
            return Result()
        if "UPDATE public.staff_profiles SET" in sql:
            self.profiles[p["id"]].update({k: v for k, v in p.items() if k not in ("id", "actor")})
            return Result()
        if "UPDATE public.users SET full_name" in sql:
            role = ROLES[p["staff_role"]]
            self.users[p["id"]].update(full_name=p["name"], staff_role_id=role["id"], staff_role_name=role["role_name"], role=p["role"], updated_at=self.users[p["id"]]["updated_at"] + timedelta(microseconds=1))
            return Result()
        if "UPDATE public.users SET status='active'" in sql:
            self.users[p["id"]].update(status="active")
            return Result()
        if "INSERT INTO public.staff_account_audit" in sql:
            self.audits.append({"actor": p["actor"], "target": p["target"], "action": p["action"], "metadata": json.loads(p["metadata"])})
            return Result()
        raise AssertionError(f"Unexpected query: {sql}")


@pytest.fixture
def db(monkeypatch):
    instance = FakeDb()
    monkeypatch.setattr(service, "SessionLocal", lambda: instance)
    return instance


@pytest.fixture
def bucket(monkeypatch):
    fake = FakeStorage()
    monkeypatch.setattr(service, "get_storage_client", lambda: fake)
    return fake


def upload(action_id, doc_type, actor=7):
    return service.store_action_document(action_id, actor, doc_type, b"%PDF-1.4 test", VALIDATED)


def ready_registration(db, bucket, **draft):
    action = db.start(draft=registration_draft(**draft))
    for doc_type in REQUIRED:
        upload(action["id"], doc_type)
    reviewed = service.review_action(action["id"], 7)
    return action, reviewed["action"]


def confirmation(revision, **extra):
    return {"confirm": True, "revision": revision, "password": PASSWORD, "password_confirmation": PASSWORD, **extra}


# ---- draft validation -------------------------------------------------------------------------

@pytest.mark.parametrize("bad", [{"application_role": "manager"}, {"full_name": "Ann Cook"}, {"password": "secret password"}, {"signed_url": "x"}])
def test_register_patch_rejects_legacy_and_secret_keys(bad):
    with pytest.raises(StaffValidationError):
        service._validate_patch("register", bad)


def test_edit_patch_cannot_change_email_and_errors_never_echo_values():
    with pytest.raises(StaffValidationError):
        service._validate_patch("edit", {"email": "changed@example.test"})
    with pytest.raises(StaffValidationError) as error:
        service._validate_patch("register", {"passport_number": "!!bad passport value!!", "date_of_birth": "12/04/1990"})
    shown = json.dumps(error.value.fields)
    assert "bad passport" not in shown and "12/04/1990" not in shown and set(error.value.fields) == {"passport_number", "date_of_birth"}


def test_patch_normalises_values_for_json_storage():
    result = service._validate_patch("register", {"passport_number": " te st 12345 ", "salary_amount": 14.5, "postcode": "sw1a1aa", "probation_months": "3", "country": ""})
    assert result == {"passport_number": "TEST12345", "salary_amount": "14.50", "postcode": "SW1A 1AA", "probation_months": 3, "country": "GB"}
    json.dumps(result)
    assert service._validate_patch("register", {"address_line2": ""}) == {"address_line2": None}
    with pytest.raises(StaffValidationError):
        service._validate_patch("register", {"staff_role_id": None})


def test_draft_is_stored_without_password_and_returned_with_masked_passport(db, bucket):
    created = service.create_action(7, {"kind": "register"})["action"]
    patched = service.patch_action(created["id"], 7, {"passport_number": "TEST12345", "given_name": "Ann"})["action"]
    assert patched["draft"]["passport_number"] == "****345" and patched["draft"]["given_name"] == "Ann"
    stored = next(iter(db.actions.values()))["draft"]
    assert stored["passport_number"] == "TEST12345" and "password" not in json.dumps(stored)


# ---- registration state machine ---------------------------------------------------------------

def test_review_requires_every_mandatory_field(db, bucket):
    action = db.start(draft={"email": "ann.cook@example.test"})
    with pytest.raises(StaffValidationError) as error:
        service.review_action(action["id"], 7)
    assert {"given_name", "passport_number", "staff_role_id"} <= set(error.value.fields)
    assert action["state"] == "draft"


def test_review_requires_the_four_documents_but_not_the_contract(db, bucket):
    action = db.start(draft=registration_draft())
    for doc_type in ("passport", "cv", "right_to_work"):
        upload(action["id"], doc_type)
    with pytest.raises(StaffValidationError) as error:
        service.review_action(action["id"], 7)
    assert "Tax document" in error.value.fields["documents"]
    assert service.get_action(action["id"], 7)["action"]["missing_documents"] == ["tax_number"]
    upload(action["id"], "tax_number")
    reviewed = service.review_action(action["id"], 7)["action"]
    assert reviewed["state"] == "review" and reviewed["missing_documents"] == []


def test_masked_review_shows_every_field_with_the_passport_masked(db, bucket):
    _, reviewed = ready_registration(db, bucket)
    after = reviewed["after"]
    assert after["passport_number"] == "****345" and "TEST12345" not in json.dumps(reviewed)
    assert after["full_name"] == "Ann Cook" and after["staff_role_name"] == "Waiter" and after["role"] == "staff"
    assert after["city"] == "Testville" and after["salary_amount"] == "14.50"
    assert sorted(d["doc_type"] for d in reviewed["documents"]) == sorted(REQUIRED)
    assert "storage_key" not in json.dumps(reviewed) and '"url"' not in json.dumps(reviewed)


def test_confirm_creates_one_active_account_profile_and_four_stored_documents(db, bucket):
    action, reviewed = ready_registration(db, bucket)
    result = service.confirm_action(action["id"], 7, confirmation(reviewed["revision"]))
    assert result["replayed"] is False and result["staff"]["status"] == "active" and result["staff"]["id"] == 55
    user = db.users[55]
    assert user["role"] == "staff" and check_password_hash(user["password_hash"], PASSWORD)
    assert len(db.profiles) == 2 and db.profiles[55]["passport_number"] == "TEST12345"
    assert sorted(d["doc_type"] for d in db.docs_in("stored")) == sorted(REQUIRED) and all(d["user_id"] == 55 for d in db.docs_in("stored"))
    assert not db.docs_in("pending")
    assert db.audit_actions().count("staff_registered") == 1 and db.audit_actions().count("staff_activated") == 1
    flat = json.dumps(db.audits) + json.dumps(db.actions[action["id"]], default=str) + json.dumps(result)
    assert PASSWORD not in flat and "TEST12345" not in flat and "1990-04-12" not in flat
    assert db.actions[action["id"]]["draft"] == {}


def test_account_stays_invited_when_a_document_is_missing_at_confirm(db, bucket):
    action, reviewed = ready_registration(db, bucket)
    next(d for d in db.docs if d["doc_type"] == "cv").update(state="deleted", deleted_at=NOW)
    with pytest.raises(StaffConflict, match="four required documents"):
        service.confirm_action(action["id"], 7, confirmation(reviewed["revision"]))
    assert 55 not in db.users and action["state"] == "review"


def test_double_confirm_and_network_retry_create_one_account_and_one_document_set(db, bucket):
    action, reviewed = ready_registration(db, bucket)
    body = confirmation(reviewed["revision"])
    first = service.confirm_action(action["id"], 7, body)
    retry = service.confirm_action(action["id"], 7, body)
    db.users[55]["full_name"] = "Changed by a later action"
    receipt = service.confirm_action(action["id"], 7, {"confirm": True, "revision": reviewed["revision"]})
    assert retry["replayed"] and receipt["replayed"] and first["staff"] == retry["staff"] == receipt["staff"]
    assert receipt["staff"]["full_name"] == "Ann Cook"
    assert sorted(u for u in db.users) == [7, 8, 9, 55] and len(db.docs_in("stored")) == 4
    assert db.audit_actions().count("staff_registered") == 1
    with pytest.raises(StaffConflict):
        service.confirm_action(action["id"], 7, {"confirm": True, "revision": reviewed["revision"] - 1})


def test_confirm_failure_rolls_everything_back_and_keeps_the_review(db, bucket):
    action, reviewed = ready_registration(db, bucket)
    db.fail_on = "SET state='completed'"
    with pytest.raises(SQLAlchemyError):
        service.confirm_action(action["id"], 7, confirmation(reviewed["revision"]))
    assert 55 not in db.users and 55 not in db.profiles and not db.docs_in("stored") and len(db.docs_in("pending")) == 4
    assert action["state"] == "review" and "staff_registered" not in db.audit_actions()
    db.fail_on = None
    assert service.confirm_action(action["id"], 7, confirmation(reviewed["revision"]))["staff"]["id"] == 55


def test_duplicate_email_has_no_account_and_keeps_pending_documents(db, bucket):
    action, reviewed = ready_registration(db, bucket)
    db.users[9]["email"] = "ann.cook@example.test"
    with pytest.raises(DuplicateStaff):
        service.confirm_action(action["id"], 7, confirmation(reviewed["revision"]))
    assert 55 not in db.users and len(db.docs_in("pending")) == 4
    with pytest.raises(DuplicateStaff):
        service.review_action(action["id"], 7)


def test_changing_a_field_or_a_document_invalidates_the_review(db, bucket):
    action, reviewed = ready_registration(db, bucket)
    service.patch_action(action["id"], 7, {"city": "Elsewhere"})
    assert action["state"] == "draft" and action["after_snapshot"] is None
    with pytest.raises(StaffConflict, match="stale"):
        service.confirm_action(action["id"], 7, confirmation(reviewed["revision"]))
    again = service.review_action(action["id"], 7)["action"]
    upload(action["id"], "cv")
    assert action["state"] == "draft"
    with pytest.raises(StaffConflict, match="stale"):
        service.confirm_action(action["id"], 7, confirmation(again["revision"]))
    assert 55 not in db.users


# ---- documents, clean-up, expiry --------------------------------------------------------------

def test_a_second_upload_of_a_type_replaces_the_pending_one_and_purges_the_old_object(db, bucket):
    action = db.start(draft=registration_draft())
    upload(action["id"], "passport")
    first_key = db.docs[0]["storage_key"]
    upload(action["id"], "passport")
    pending = db.docs_in("pending")
    assert len(pending) == 1 and pending[0]["storage_key"] != first_key
    assert first_key not in bucket.objects and pending[0]["storage_key"] in bucket.objects
    assert [d["state"] for d in db.docs] == ["deleted", "pending"]
    assert "staff_document_deleted" in db.audit_actions()


def test_failed_database_step_removes_the_just_uploaded_object(db, bucket):
    action = db.start(draft=registration_draft())
    db.fail_on = "INSERT INTO public.staff_documents"
    with pytest.raises(SQLAlchemyError):
        upload(action["id"], "passport")
    assert not bucket.objects and not db.docs


def test_failed_storage_write_leaves_no_row(db, bucket):
    action = db.start(draft=registration_draft())
    bucket.fail_upload = True
    with pytest.raises(storage.DocumentStorageError):
        upload(action["id"], "passport")
    assert not bucket.objects and not db.docs


def _watch_locks(db, bucket, monkeypatch):
    """Record storage calls and fail if one happens while the advisory lock is held."""
    state = {"locked": False, "log": []}
    real_execute, real_commit, real_rollback = db.execute, db.commit, db.rollback

    def execute(query, params=None):
        if "pg_advisory_xact_lock" in str(query):
            state["locked"] = True
            state["log"].append("lock")
        return real_execute(query, params)

    def release(real):
        def inner():
            state["locked"] = False
            return real()
        return inner

    def guard(name, real):
        def inner(*args):
            assert not state["locked"], f"storage {name} ran while the manager lock was held"
            state["log"].append(name)
            return real(*args)
        return inner

    monkeypatch.setattr(db, "execute", execute)
    monkeypatch.setattr(db, "commit", release(real_commit))
    monkeypatch.setattr(db, "rollback", release(real_rollback))
    monkeypatch.setattr(bucket, "upload", guard("upload", bucket.upload))
    monkeypatch.setattr(bucket, "delete", guard("delete", bucket.delete))
    return state


def test_upload_runs_before_the_locked_write_and_never_under_the_manager_lock(db, bucket, monkeypatch):
    action = db.start(draft=registration_draft())
    state = _watch_locks(db, bucket, monkeypatch)
    upload(action["id"], "passport")
    assert state["log"][0] == "upload" and state["log"].count("lock") == 1 and state["log"].index("upload") < state["log"].index("lock")
    assert len(db.docs_in("pending")) == 1 and len(bucket.objects) == 1


def test_rejected_uploads_write_no_object_and_take_no_lock(db, bucket, monkeypatch):
    action = db.start(draft=registration_draft())
    expired = db.start(actor=8, draft=registration_draft(), expires_at=datetime.now(timezone.utc) - timedelta(seconds=1))
    state = _watch_locks(db, bucket, monkeypatch)
    with pytest.raises(StaffNotFound):
        upload(action["id"], "cv", actor=8)
    with pytest.raises(StaffNotFound):
        upload(uuid.uuid4(), "cv")
    with pytest.raises(StaffConflict):
        upload(expired["id"], "cv", actor=8)
    with pytest.raises(StaffValidationError):
        upload(action["id"], "selfie")
    db.actor = {"role": "staff", "status": "active"}
    with pytest.raises(service.StaffChatForbidden):
        upload(action["id"], "cv")
    assert state["log"] == [] and not bucket.objects and not db.docs


@pytest.mark.parametrize("change", ["authority", "expiry", "database"])
def test_failed_locked_write_deletes_the_object_after_the_lock_is_released(db, bucket, monkeypatch, change):
    action = db.start(draft=registration_draft())
    state = _watch_locks(db, bucket, monkeypatch)
    real_upload = bucket.upload

    def upload_then_change(key, data, content_type):
        real_upload(key, data, content_type)
        if change == "authority":
            db.actor = {"role": "staff", "status": "active"}
        elif change == "expiry":
            action["expires_at"] = datetime.now(timezone.utc) - timedelta(seconds=1)
        else:
            db.fail_on = "INSERT INTO public.staff_documents"

    monkeypatch.setattr(bucket, "upload", upload_then_change)
    expected = {"authority": service.StaffChatForbidden, "expiry": StaffConflict, "database": SQLAlchemyError}[change]
    with pytest.raises(expected):
        upload(action["id"], "passport")
    assert state["log"].count("delete") == 1 and not bucket.objects and not db.docs


def test_cancel_deletes_pending_objects_and_rows(db, bucket):
    action = db.start(draft=registration_draft())
    for doc_type in ("passport", "cv"):
        upload(action["id"], doc_type)
    assert len(bucket.objects) == 2
    assert service.cancel_action(action["id"], 7) == {"cancelled": True}
    assert not bucket.objects and not db.docs_in("pending") and len(db.docs_in("deleted")) == 2
    assert action["draft"] == {} and action["state"] == "cancelled"
    with pytest.raises(StaffConflict):
        service.confirm_action(action["id"], 7, confirmation(1))
    assert "staff_document_deleted" in db.audit_actions() and not db.users.keys() - {7, 8, 9}


def test_expiry_sweeps_every_actors_drafts_and_documents(db, bucket):
    mine = db.start(actor=7, draft=registration_draft())
    theirs = db.start(actor=8, draft=registration_draft(email="other@example.test"))
    upload(theirs["id"], "passport", actor=8)
    upload(mine["id"], "passport", actor=7)
    theirs["expires_at"] = datetime.now(timezone.utc) - timedelta(seconds=1)
    assert service.current_action(7)["action"]["id"] == str(mine["id"])
    assert theirs["state"] == "expired" and theirs["draft"] == {}
    assert len(bucket.objects) == 1 and len(db.docs_in("pending")) == 1 and db.docs_in("pending")[0]["chat_action_id"] == mine["id"]
    assert any(a["metadata"].get("reason") == "draft_expired" for a in db.audits)


def test_expired_draft_cannot_be_confirmed_or_extended(db, bucket):
    action, reviewed = ready_registration(db, bucket)
    action["expires_at"] = datetime.now(timezone.utc) - timedelta(seconds=1)
    with pytest.raises(StaffConflict, match="expired"):
        service.confirm_action(action["id"], 7, confirmation(reviewed["revision"]))
    assert action["state"] == "expired" and not bucket.objects and 55 not in db.users
    with pytest.raises(StaffConflict):
        upload(action["id"], "cv")


def test_failed_object_delete_is_retried_by_the_next_sweep(db, bucket):
    action = db.start(draft=registration_draft())
    upload(action["id"], "passport")
    bucket.fail_delete = True
    service.cancel_action(action["id"], 7)
    assert len(bucket.objects) == 1 and len(db.docs_in("pending")) == 1
    bucket.fail_delete = False
    assert service.purge_orphaned_documents() == 1
    assert not bucket.objects and not db.docs_in("pending")


def test_detached_and_orphaned_pending_rows_are_purged(db, bucket):
    orphan = db.add_doc(None, "cv")
    bucket.objects[orphan["storage_key"]] = b"x"
    live = db.start(draft={})
    kept = db.add_doc(live, "passport")
    bucket.objects[kept["storage_key"]] = b"x"
    assert service.purge_orphaned_documents() == 1
    assert orphan["state"] == "deleted" and kept["state"] == "pending" and list(bucket.objects) == [kept["storage_key"]]


def test_purge_never_raises_when_storage_is_not_configured(db, monkeypatch):
    def broken():
        raise storage.DocumentStorageNotConfigured()
    monkeypatch.setattr(service, "get_storage_client", broken)
    db.add_doc(None, "cv")
    assert service.purge_orphaned_documents() == 0
    assert service.current_action(7) == {"action": None}


# ---- authorization ----------------------------------------------------------------------------

@pytest.mark.parametrize("actor", [{"role": "staff", "status": "active"}, {"role": "supervisor", "status": "active"}, {"role": "manager", "status": "inactive"}, None])
def test_only_active_managers_may_use_chat_registration_and_edit(db, bucket, actor):
    action = db.start(draft=registration_draft())
    reviewed = db.start(actor=7, state="review", revision=4, kind="edit", target=9)
    db.actor = actor
    calls = [lambda: service.create_action(7, {"kind": "register"}), lambda: service.create_action(7, {"kind": "edit", "target_user_id": 9}),
             lambda: service.patch_action(action["id"], 7, {"city": "X"}), lambda: upload(action["id"], "cv"),
             lambda: service.review_action(action["id"], 7), lambda: service.confirm_action(reviewed["id"], 7, confirmation(4)),
             lambda: service.cancel_action(action["id"], 7)]
    for call in calls:
        with pytest.raises(service.StaffChatForbidden):
            call()
    assert not bucket.objects and not db.docs and not db.audits and 55 not in db.users


def test_another_actor_cannot_read_change_or_confirm_a_draft(db, bucket):
    action, reviewed = ready_registration(db, bucket)
    for call in (lambda: service.get_action(action["id"], 8), lambda: service.confirm_action(action["id"], 8, confirmation(reviewed["revision"])),
                 lambda: upload(action["id"], "cv", actor=8), lambda: service.patch_action(action["id"], 8, {"city": "X"})):
        with pytest.raises(StaffNotFound):
            call()
    assert 55 not in db.users


def test_second_action_requires_an_explicit_cancel(db, bucket):
    first = service.create_action(7, {"kind": "register"})["action"]
    with pytest.raises(StaffConflict, match="Finish or cancel"):
        service.create_action(7, {"kind": "register"})
    service.cancel_action(first["id"], 7)
    assert service.create_action(7, {"kind": "edit", "target_user_id": 9})["action"]["target_user_id"] == 9


def test_upload_rejects_an_unsupported_document_type(db, bucket):
    action = db.start(draft={})
    with pytest.raises(StaffValidationError):
        upload(action["id"], "selfie")
    assert not bucket.objects


# ---- edit -------------------------------------------------------------------------------------

def edit_action(db, **draft):
    return db.start(kind="edit", target=9, draft=draft)


def test_edit_review_masks_before_and_shows_the_typed_after(db, bucket):
    action = edit_action(db, passport_number="TEST99999", postcode="E1 6AN", date_of_birth="1991-01-02")
    reviewed = service.review_action(action["id"], 7)["action"]
    assert reviewed["before"]["passport_number"] == "****345" and reviewed["before"]["date_of_birth"] == "**/**/****"
    assert reviewed["before"]["postcode"] == "SW1A ***"
    assert reviewed["after"]["passport_number"] == "****999" and reviewed["after"]["postcode"] == "E1 6AN"
    assert "TEST12345" not in json.dumps(reviewed) and "TEST99999" not in json.dumps(reviewed) and "1990-04-12" not in json.dumps(reviewed)
    assert action["expected_updated_at"] == NOW


def test_edit_confirm_updates_the_profile_once_and_audits_field_names_only(db, bucket):
    action = edit_action(db, city="Newtown", given_name="Anna")
    reviewed = service.review_action(action["id"], 7)["action"]
    result = service.confirm_action(action["id"], 7, {"confirm": True, "revision": reviewed["revision"]})
    assert db.profiles[9]["city"] == "Newtown" and db.users[9]["full_name"] == "Anna Cook" and result["staff"]["full_name"] == "Anna Cook"
    updated = [a for a in db.audits if a["action"] == "staff_profile_updated"]
    assert len(updated) == 1 and "Newtown" not in json.dumps(db.audits) and updated[0]["metadata"]["chat_action_id"] == str(action["id"])
    replay = service.confirm_action(action["id"], 7, {"confirm": True, "revision": reviewed["revision"]})
    assert replay["replayed"] and len([a for a in db.audits if a["action"] == "staff_profile_updated"]) == 1


def test_edit_cannot_set_a_password_and_stale_version_changes_nothing(db, bucket):
    action = edit_action(db, city="Newtown")
    reviewed = service.review_action(action["id"], 7)["action"]
    with pytest.raises(StaffValidationError):
        service.confirm_action(action["id"], 7, confirmation(reviewed["revision"]))
    db.users[9]["updated_at"] += timedelta(seconds=1)
    with pytest.raises(StaffConflict, match="changed since review"):
        service.confirm_action(action["id"], 7, {"confirm": True, "revision": reviewed["revision"]})
    assert db.profiles[9]["city"] == "Testville" and not db.audits


def test_edit_replaces_a_stored_document_and_supersedes_the_old_one(db, bucket):
    old = db.add_doc(None, "passport", state="stored", user_id=9)
    action = edit_action(db)
    upload(action["id"], "passport")
    reviewed = service.review_action(action["id"], 7)["action"]
    service.confirm_action(action["id"], 7, {"confirm": True, "revision": reviewed["revision"]})
    assert old["state"] == "superseded" and len(db.docs_in("stored")) == 1 and db.docs_in("stored")[0]["user_id"] == 9
    assert {"staff_document_uploaded", "staff_document_superseded"} <= set(db.audit_actions())


def test_edit_with_nothing_to_change_or_without_a_profile_is_refused(db, bucket):
    with pytest.raises(StaffConflict, match="nothing to change"):
        service.review_action(edit_action(db)["id"], 7)
    del db.profiles[9]
    with pytest.raises(StaffConflict, match="no profile"):
        service.review_action(edit_action(db, city="X")["id"], 7)


def test_edit_keeps_the_last_manager_guard(db, bucket):
    del db.users[8]
    db.users[9].update(role="manager", staff_role_id=5, staff_role_name="Owner")
    db.users[7].update(status="inactive")
    db.users[9]["status"] = "active"
    action = edit_action(db, staff_role_id=2)
    reviewed = service.review_action(action["id"], 7)["action"]
    with pytest.raises(StaffConflict, match="last active manager"):
        service.confirm_action(action["id"], 7, {"confirm": True, "revision": reviewed["revision"]})


def test_management_role_requires_a_fixed_salary_at_review(db, bucket):
    action = db.start(draft=registration_draft(staff_role_id=5, salary_type="hourly"))
    for doc_type in REQUIRED:
        upload(action["id"], doc_type)
    with pytest.raises(StaffValidationError) as error:
        service.review_action(action["id"], 7)
    assert "salary_type" in error.value.fields


# ---- chat upload endpoint ---------------------------------------------------------------------

@pytest.fixture
def client(monkeypatch):
    app = Flask(__name__)
    app.config["ROLE"] = "manager"
    app.register_blueprint(staff_bp, url_prefix="/staff")

    @app.before_request
    def actor():
        if app.config["ROLE"]:
            g.current_user = {"id": 7, "role": app.config["ROLE"]}
    monkeypatch.setattr(controller, "reserve_staff_chat_attempt", lambda _: 0)
    return app.test_client()


PDF = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"


def post_file(client, action_id, doc_type="passport", data=PDF, name="scan.pdf", ctype="application/pdf"):
    form = {"file": (io.BytesIO(data), name, ctype)}
    if doc_type is not None:
        form["doc_type"] = doc_type
    return client.post(f"/staff/chat-actions/{action_id}/documents", data=form, content_type="multipart/form-data")


def test_chat_upload_validates_then_stores_and_never_returns_a_key_or_url(client, monkeypatch):
    seen = []
    monkeypatch.setattr(controller, "store_action_document", lambda action, actor, doc_type, data, validated: seen.append((actor, doc_type, validated.content_type)) or {"action": {"id": str(action), "documents": [{"doc_type": doc_type}]}})
    action_id = uuid.uuid4()
    response = post_file(client, action_id)
    assert response.status_code == 201 and seen == [(7, "passport", "application/pdf")]
    assert "storage_key" not in response.get_data(as_text=True) and '"url"' not in response.get_data(as_text=True)
    assert post_file(client, action_id, doc_type="selfie").status_code == 400
    assert post_file(client, action_id, doc_type=None).status_code == 400
    assert post_file(client, action_id, data=b"<html><script>x</script></html>", name="a.pdf").status_code == 400
    assert post_file(client, action_id, data=b"\x00" * 10, name="a.exe", ctype="application/x-msdownload").status_code == 400
    assert client.post(f"/staff/chat-actions/{action_id}/documents", json={"doc_type": "cv"}).status_code == 400
    assert len(seen) == 1


@pytest.mark.parametrize("role,expected", [("staff", 403), ("supervisor", 403)])
def test_chat_upload_is_management_only(client, monkeypatch, role, expected):
    monkeypatch.setattr(controller, "store_action_document", lambda *_: pytest.fail("Unexpected upload"))
    client.application.config["ROLE"] = role
    assert post_file(client, uuid.uuid4()).status_code == expected


def test_chat_upload_maps_conflicts_and_storage_failures_without_detail(client, monkeypatch, caplog):
    def conflict(*_): raise StaffConflict("This staff action expired. Start again.")
    monkeypatch.setattr(controller, "store_action_document", conflict)
    assert post_file(client, uuid.uuid4()).status_code == 409
    def down(*_): raise storage.DocumentStorageError()
    monkeypatch.setattr(controller, "store_action_document", down)
    response = post_file(client, uuid.uuid4())
    assert response.status_code == 502 and "TEST" not in response.get_data(as_text=True)
    def database(*_): raise SQLAlchemyError("private@example.test secret")
    monkeypatch.setattr(controller, "store_action_document", database)
    assert post_file(client, uuid.uuid4()).status_code == 503 and "private@example.test" not in caplog.text


def test_no_chat_module_forwards_staff_values_to_a_model_provider():
    import inspect
    source = inspect.getsource(service)
    assert "cloudflare" not in source.lower() and "openai" not in source.lower() and "requests" not in source
