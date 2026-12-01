"""Manager-only, database-backed draft and once-only staff-chat actions (#81 P5).

The chat model never handles this state. Registration and edit use the same
profile and document services as the staff pages: the draft holds the profile
fields (never a password), documents are uploaded as ``pending`` rows linked to
the draft, and Confirm creates or updates the account, profile and document
links in one transaction. Passwords enter only at confirmation, are hashed by
the profile service and are never put in draft JSON, snapshots or audit rows.
System access is derived from the job role; ``application_role`` is not accepted.
"""

import json
import logging
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.db.dbcon import SessionLocal
from app.services import document_storage_service as storage
from app.services import staff_audit_events as events
from app.services.permission_service import ROLE_MANAGER, STATUS_ACTIVE
from app.services.staff_document_service import get_storage_client
from app.services.staff_profile_service import (
    PROFILE_COLUMNS,
    _audit_event,
    _job_role,
    create_in_transaction,
    update_in_transaction,
)
from app.services.staff_profile_validation import (
    PROFILE_FIELDS,
    _staff_role_id,
    check_profile_consistency,
    normalize_profile_fields,
    validate_edit_draft,
    validate_registration_draft,
)
from app.services.staff_retention import DOCUMENT_RETENTION_YEARS, add_years
from app.services.staff_service import (
    REQUIRED_DOCUMENT_TYPES,
    DuplicateStaff,
    StaffConflict,
    StaffNotFound,
    SAFE_SELECT,
    activate_when_documents_complete,
    get_staff_by_id,
    _lock_manager_membership,
)
from app.services.staff_validation_service import (
    EMAIL_RE,
    StaffValidationError,
    validate_password,
)
from app.utils.sensitive_data import mask_passport, mask_profile

logger = logging.getLogger(__name__)

REGISTER_FIELDS = frozenset(PROFILE_FIELDS) | {"email", "staff_role_id"}
EDIT_FIELDS = frozenset(PROFILE_FIELDS) | {"staff_role_id"}
ACTION_FIELDS = "id,actor_user_id,kind,state,target_user_id,draft,before_snapshot,after_snapshot,expected_updated_at,revision,result_user_id,result_snapshot,expires_at"
DOCUMENT_LABELS = {"passport": "Passport", "right_to_work": "Right to work", "tax_number": "Tax document", "cv": "CV", "employment_contract": "Signed contract"}
PURGE_BATCH = 50
_CLEARED = "draft='{}'::jsonb,before_snapshot=NULL,after_snapshot=NULL,expected_updated_at=NULL"


class StaffChatForbidden(PermissionError):
    pass


def _authorize_actor(db, actor_id):
    # Use the same lock ordering as account demotion/deactivation. A valid token
    # cannot race an actor's loss of manager authority during a confirmed write.
    _lock_manager_membership(db)
    actor = db.execute(text("SELECT role,status FROM public.users WHERE id=:id FOR SHARE"), {"id": actor_id}).mappings().first()
    if not actor or actor["role"] != ROLE_MANAGER or actor["status"] != STATUS_ACTIVE:
        raise StaffChatForbidden("An active manager account is required.")


def _expire_actions(db):
    """Expire every actor's overdue drafts so abandoned personal data never lingers."""
    db.execute(text(f"""UPDATE public.staff_chat_actions SET state='expired',{_CLEARED}
        WHERE state IN ('draft','review') AND expires_at<=now()"""))


def _object(value):
    if not isinstance(value, dict):
        raise StaffValidationError({"body": "Send a JSON object."})
    return value


def _action_id(value):
    try:
        return uuid.UUID(str(value))
    except (TypeError, ValueError, AttributeError) as error:
        raise StaffValidationError({"action_id": "Invalid action identifier."}) from error


def _json(value):
    return json.loads(value) if isinstance(value, str) else (value or {})


def _json_safe(value):
    if isinstance(value, Decimal):
        return format(value, "f")
    return value.isoformat() if isinstance(value, date) else value


def _public_draft(draft):
    """The draft as the browser sees it: the passport is always masked."""
    shown = dict(draft)
    if shown.get("passport_number"):
        shown["passport_number"] = mask_passport(shown["passport_number"])
    return shown


def _pending_documents(db, action_id):
    rows = db.execute(text("""SELECT id,doc_type,content_type,size_bytes,uploaded_at FROM public.staff_documents
        WHERE chat_action_id=:id AND state='pending' ORDER BY doc_type"""), {"id": action_id}).mappings().all()
    return [{"id": str(r["id"]), "doc_type": r["doc_type"], "state": "pending", "content_type": r["content_type"],
             "size_bytes": r["size_bytes"], "uploaded_at": r["uploaded_at"].isoformat() if r.get("uploaded_at") else None} for r in rows]


def _public_action(row, documents=()):
    active = row["state"] in ("draft", "review")
    return {
        "id": str(row["id"]),
        "kind": row["kind"],
        "state": row["state"],
        "draft": _public_draft(_json(row["draft"])),
        "revision": row["revision"],
        "target_user_id": row["target_user_id"],
        "before": _json(row["before_snapshot"]) if row["before_snapshot"] else None,
        "after": _json(row["after_snapshot"]) if row["after_snapshot"] else None,
        "result": _json(row["result_snapshot"]) if row["state"] == "completed" and row["result_snapshot"] else None,
        "documents": list(documents) if active else [],
        "missing_documents": [t for t in REQUIRED_DOCUMENT_TYPES if t not in {d["doc_type"] for d in documents}] if active and row["kind"] == "register" else [],
        "expires_at": row["expires_at"].isoformat(),
    }


def _snapshot(row):
    return {
        "id": row["id"],
        "full_name": row["full_name"],
        "email": row["email"],
        "role": row["role"],
        "staff_role_id": row["staff_role_id"],
        "staff_role_name": row["staff_role_name"],
        "status": row["status"],
    }


def _get_action(db, action_id, actor_id, lock=True):
    suffix = " FOR UPDATE" if lock else ""
    row = db.execute(
        text(f"SELECT {ACTION_FIELDS} FROM public.staff_chat_actions WHERE id=:id AND actor_user_id=:actor{suffix}"),
        {"id": _action_id(action_id), "actor": actor_id},
    ).mappings().first()
    if not row:
        raise StaffNotFound("Staff-chat action not found.")
    return row


def _require_active(db, row):
    if row["expires_at"] <= datetime.now(timezone.utc):
        _expire_actions(db)
        db.commit()
        purge_orphaned_documents()
        raise StaffConflict("This staff action expired. Start again.")
    if row["state"] not in ("draft", "review"):
        raise StaffConflict("This staff action is no longer active.")


# --- Compensating clean-up of pending documents --------------------------------------------------

def purge_orphaned_documents(client=None):
    """Delete pending objects whose draft is cancelled, expired, gone or replaced.

    The bucket object is deleted first; the row becomes ``deleted`` only afterwards, so a failed
    delete is retried by the next sweep. Failures never reach the caller and log fixed text only.
    Returns how many documents were purged.
    """
    try:
        with SessionLocal() as db:
            try:
                rows = db.execute(text("""SELECT d.id,d.doc_type,d.storage_key,d.chat_action_id,a.actor_user_id,a.state AS action_state
                    FROM public.staff_documents d LEFT JOIN public.staff_chat_actions a ON a.id=d.chat_action_id
                    WHERE d.state='pending' AND (d.chat_action_id IS NULL OR a.state NOT IN ('draft','review'))
                    ORDER BY d.uploaded_at LIMIT :limit FOR UPDATE OF d SKIP LOCKED"""), {"limit": PURGE_BATCH}).mappings().all()
                if not rows:
                    db.rollback()
                    return 0
                client = client or get_storage_client()
                purged = 0
                for doc in rows:
                    try:
                        client.delete([doc["storage_key"]])
                    except storage.DocumentStorageError:
                        logger.error("A pending staff document could not be purged yet.")
                        continue
                    db.execute(text("UPDATE public.staff_documents SET state='deleted',deleted_at=now() WHERE id=:id AND state='pending'"), {"id": doc["id"]})
                    reason = {"cancelled": "draft_cancelled", "expired": "draft_expired"}.get(doc["action_state"], "management")
                    _audit_event(db, doc["actor_user_id"], None, events.STAFF_DOCUMENT_DELETED, document_id=str(doc["id"]),
                                 doc_type=doc["doc_type"], reason=reason, chat_action_id=doc["chat_action_id"])
                    purged += 1
                db.commit()
                return purged
            except Exception:
                db.rollback()
                raise
    except Exception:
        logger.error("Pending staff documents could not be purged.")
        return 0


# --- Reads ---------------------------------------------------------------------------------------

def lookup_staff(query):
    if not isinstance(query, str) or not 2 <= len(query.strip()) <= 80:
        raise StaffValidationError({"query": "Search by 2 to 80 characters of name or email."})
    clean = query.strip()
    escaped = clean.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    with SessionLocal() as db:
        rows = db.execute(text(SAFE_SELECT + " WHERE lower(u.email)=:exact OR u.full_name ILIKE :pattern ESCAPE '\\' ORDER BY CASE WHEN lower(u.email)=:exact THEN 0 ELSE 1 END,u.full_name,u.id LIMIT 11"), {"exact": clean.lower(), "pattern": f"%{escaped}%"}).mappings().all()
    return {"matches": [_snapshot(row) for row in rows[:10]], "more": len(rows) > 10}


def current_action(actor_id):
    with SessionLocal() as db:
        _expire_actions(db)
        db.commit()
        row = db.execute(text(f"SELECT {ACTION_FIELDS} FROM public.staff_chat_actions WHERE actor_user_id=:actor AND state IN ('draft','review') AND expires_at>now() ORDER BY created_at DESC LIMIT 1"), {"actor": actor_id}).mappings().first()
        result = {"action": _public_action(row, _pending_documents(db, row["id"])) if row else None}
    purge_orphaned_documents()
    return result


def get_action(action_id, actor_id):
    with SessionLocal() as db:
        _expire_actions(db)
        db.commit()
        row = _get_action(db, action_id, actor_id, lock=False)
        result = {"action": _public_action(row, _pending_documents(db, row["id"]))}
    purge_orphaned_documents()
    return result


def create_action(actor_id, values):
    values = _object(values)
    if set(values) - {"kind", "target_user_id"}:
        raise StaffValidationError({"body": "Unsupported action fields."})
    kind = values.get("kind")
    if kind not in ("register", "edit"):
        raise StaffValidationError({"kind": "Choose register or edit."})
    target = values.get("target_user_id")
    if kind == "register" and target is not None:
        raise StaffValidationError({"target_user_id": "Registration has no existing account."})
    if kind == "edit" and (type(target) is not int or target < 1):
        raise StaffValidationError({"target_user_id": "Choose an exact staff account first."})
    action_id = uuid.uuid4()
    with SessionLocal() as db:
        try:
            _authorize_actor(db, actor_id)
            _expire_actions(db)
            active = db.execute(text("SELECT id FROM public.staff_chat_actions WHERE actor_user_id=:actor AND state IN ('draft','review') FOR UPDATE"), {"actor": actor_id}).first()
            if active:
                raise StaffConflict("Finish or cancel your current staff action first.")
            if target is not None and not db.execute(text("SELECT 1 FROM public.users WHERE id=:id"), {"id": target}).first():
                raise StaffNotFound("Staff account not found.")
            db.execute(text("INSERT INTO public.staff_chat_actions(id,actor_user_id,kind,state,target_user_id) VALUES(:id,:actor,:kind,'draft',:target)"), {"id": action_id, "actor": actor_id, "kind": kind, "target": target})
            db.commit()
        except IntegrityError as error:
            db.rollback()
            raise StaffConflict("Finish or cancel your current staff action first.") from error
        except Exception:
            db.rollback()
            raise
    return {"action": get_action(action_id, actor_id)["action"]}


# --- Draft ---------------------------------------------------------------------------------------

def _validate_patch(kind, values):
    """Validate one draft patch. Messages are fixed text and never echo the value."""
    values = _object(values)
    allowed = REGISTER_FIELDS if kind == "register" else EDIT_FIELDS
    if not values or set(values) - allowed:
        raise StaffValidationError({"body": "Only the staff fields for this action are allowed. Passwords and system access are not draft fields."})
    fields = {}
    result = {}
    profile_input = {key: value for key, value in values.items() if key in PROFILE_FIELDS}
    normalized, errors = normalize_profile_fields(profile_input)
    fields.update(errors)
    result.update({key: _json_safe(value) for key, value in normalized.items()})
    if "country" in profile_input and "country" not in normalized and "country" not in errors and kind == "register":
        result["country"] = "GB"  # an empty country means the GB default
    if "email" in values:
        value = values["email"]
        if not isinstance(value, str) or not EMAIL_RE.fullmatch(value.strip()) or len(value.strip()) > 254:
            fields["email"] = "Enter a valid email address."
        else:
            result["email"] = value.strip().lower()
    if "staff_role_id" in values:
        number, error = _staff_role_id(values["staff_role_id"])
        if error:
            fields["staff_role_id"] = error
        else:
            result["staff_role_id"] = number
    if fields:
        raise StaffValidationError(fields)
    if not result:
        raise StaffValidationError({"body": "There is nothing to change."})
    return result


def patch_action(action_id, actor_id, values):
    with SessionLocal() as db:
        _authorize_actor(db, actor_id)
        row = _get_action(db, action_id, actor_id)
        _require_active(db, row)
        patch = _validate_patch(row["kind"], values)
        draft = {**_json(row["draft"]), **patch}
        db.execute(text("UPDATE public.staff_chat_actions SET draft=CAST(:draft AS jsonb),state='draft',before_snapshot=NULL,after_snapshot=NULL,expected_updated_at=NULL,revision=revision+1 WHERE id=:id"), {"draft": json.dumps(draft), "id": row["id"]})
        db.commit()
    return get_action(action_id, actor_id)


# --- Documents -----------------------------------------------------------------------------------

def store_action_document(action_id, actor_id, doc_type, data, validated, client=None):
    """Store one validated file as a pending document of this draft.

    A second upload of the same type replaces the pending one: the old row is detached (and its
    object purged after the commit). The upload (up to 4 MB) never runs while the manager advisory
    lock or a row lock is held: an unlocked pre-check rejects bad calls before any object is
    written, the object is uploaded, and only then does the short locked transaction re-authorize
    and write the rows. If that write fails, the just-written object is deleted.
    """
    if doc_type not in events.DOCUMENT_TYPES:
        raise StaffValidationError({"doc_type": "Choose a supported document type."})
    client = client or get_storage_client()
    key = storage.new_storage_key()
    document_id = uuid.uuid4()
    with SessionLocal() as db:  # unlocked pre-check; the locked transaction below stays authoritative
        actor = db.execute(text("SELECT role,status FROM public.users WHERE id=:id"), {"id": actor_id}).mappings().first()
        if not actor or actor["role"] != ROLE_MANAGER or actor["status"] != STATUS_ACTIVE:
            raise StaffChatForbidden("An active manager account is required.")
        _require_active(db, _get_action(db, action_id, actor_id, lock=False))
    client.upload(key, data, validated.content_type)
    with SessionLocal() as db:
        try:
            _authorize_actor(db, actor_id)
            row = _get_action(db, action_id, actor_id)
            _require_active(db, row)
            old = db.execute(text("SELECT id FROM public.staff_documents WHERE chat_action_id=:a AND doc_type=:t AND state='pending' FOR UPDATE"), {"a": row["id"], "t": doc_type}).mappings().first()
            if old:
                db.execute(text("UPDATE public.staff_documents SET chat_action_id=NULL WHERE id=:id"), {"id": old["id"]})
            db.execute(text("""INSERT INTO public.staff_documents(id,user_id,chat_action_id,doc_type,state,storage_key,content_type,
                size_bytes,sha256,original_filename,uploaded_by) VALUES(:id,NULL,:action,:doc_type,'pending',:key,:content_type,
                :size,:sha,:filename,:actor)"""),
                       {"id": str(document_id), "action": row["id"], "doc_type": doc_type, "key": key,
                        "content_type": validated.content_type, "size": validated.size_bytes, "sha": validated.sha256,
                        "filename": validated.filename, "actor": actor_id})
            db.execute(text("UPDATE public.staff_chat_actions SET state='draft',before_snapshot=NULL,after_snapshot=NULL,expected_updated_at=NULL,revision=revision+1 WHERE id=:id"), {"id": row["id"]})
            db.commit()
        except Exception:
            db.rollback()  # ends the transaction, releasing every lock, before storage is touched again
            try:
                client.delete([key])
            except storage.DocumentStorageError:
                logger.error("A pending document could not be cleaned up after a failed write.")
            raise
    purge_orphaned_documents(client)
    return {"action": get_action(action_id, actor_id)["action"]}


def _attach_pending_documents(db, row, user_id, actor_id):
    """Turn the draft's pending documents into stored ones for ``user_id`` (supersedes the current ones)."""
    pending = db.execute(text("""SELECT id,doc_type,content_type,size_bytes FROM public.staff_documents
        WHERE chat_action_id=:a AND state='pending' ORDER BY doc_type FOR UPDATE"""), {"a": row["id"]}).mappings().all()
    end = db.execute(text("SELECT employment_end_date FROM public.staff_profiles WHERE user_id=:id"), {"id": user_id}).scalar()
    for doc in pending:
        current = db.execute(text("SELECT id FROM public.staff_documents WHERE user_id=:u AND doc_type=:t AND state='stored' FOR UPDATE"), {"u": user_id, "t": doc["doc_type"]}).mappings().first()
        if current:  # supersede first: the unique index allows one stored row per type
            db.execute(text("UPDATE public.staff_documents SET state='superseded' WHERE id=:id"), {"id": current["id"]})
        retention = add_years(end, DOCUMENT_RETENTION_YEARS[doc["doc_type"]]) if end else None
        db.execute(text("UPDATE public.staff_documents SET state='stored',user_id=:u,retention_until=:r WHERE id=:id AND state='pending'"), {"u": user_id, "r": retention, "id": doc["id"]})
        _audit_event(db, actor_id, user_id, events.STAFF_DOCUMENT_UPLOADED, document_id=str(doc["id"]), doc_type=doc["doc_type"],
                     content_type=doc["content_type"], size_bytes=doc["size_bytes"], chat_action_id=row["id"])
        if current:
            _audit_event(db, actor_id, user_id, events.STAFF_DOCUMENT_SUPERSEDED, document_id=str(current["id"]), doc_type=doc["doc_type"], replaced_by=str(doc["id"]))
    return len(pending)


# --- Review --------------------------------------------------------------------------------------

def _role_display(role, access):
    return {"staff_role_id": role["id"], "staff_role_name": role["role_name"], "branch": role["branch"], "area": role["area"], "role": access}


def _review_register(db, draft, documents):
    values = validate_registration_draft(draft)
    role, access = _job_role(db, values["staff_role_id"])
    profile = {key: values.get(key) for key in PROFILE_COLUMNS}
    check_profile_consistency(profile, role)
    if db.execute(text("SELECT 1 FROM public.users WHERE lower(email)=:email"), {"email": values["email"]}).first():
        raise DuplicateStaff("An account already uses this email address.")
    missing = [t for t in REQUIRED_DOCUMENT_TYPES if t not in {d["doc_type"] for d in documents}]
    if missing:
        raise StaffValidationError({"documents": "Upload the required documents first: " + ", ".join(DOCUMENT_LABELS[t] for t in missing) + "."})
    shown = {**{key: _json_safe(value) for key, value in profile.items()}, "email": values["email"],
             "full_name": f"{profile['given_name']} {profile['family_name']}", **_role_display(role, access), "status": STATUS_ACTIVE}
    shown["passport_number"] = mask_passport(shown["passport_number"])
    return None, shown, None


def _review_edit(db, row, draft):
    member = db.execute(text(SAFE_SELECT + " WHERE u.id=:id"), {"id": row["target_user_id"]}).mappings().first()
    if not member:
        raise StaffNotFound("Staff account not found.")
    current = db.execute(text("SELECT " + ",".join(PROFILE_COLUMNS) + ",employment_end_date FROM public.staff_profiles WHERE user_id=:id"), {"id": row["target_user_id"]}).mappings().first()
    if not current:
        raise StaffConflict("This account has no profile yet. Complete its profile on the Staff page first.")
    values = validate_edit_draft(draft)
    end = current["employment_end_date"]
    current = {key: current[key] for key in PROFILE_COLUMNS}
    merged = {**current, **{key: values[key] for key in PROFILE_COLUMNS if key in values}}
    role, access = _job_role(db, values.get("staff_role_id", member["staff_role_id"]))
    check_profile_consistency({**merged, "employment_end_date": end}, role)
    changed = [key for key in PROFILE_COLUMNS if merged[key] != current[key]]
    before = {**_snapshot(member), **{key: _json_safe(value) for key, value in mask_profile({k: current[k] for k in changed}).items()}}
    shown_after = {key: _json_safe(merged[key]) for key in changed}
    if "passport_number" in shown_after:
        shown_after["passport_number"] = mask_passport(shown_after["passport_number"])
    after = {**_snapshot(member), **shown_after, **_role_display(role, access)}
    if set(changed) & {"given_name", "family_name"}:
        after["full_name"] = f"{merged['given_name']} {merged['family_name']}"
    changes = bool(changed) or role["id"] != member["staff_role_id"]
    return before, after, (member["updated_at"], changes)


def review_action(action_id, actor_id):
    with SessionLocal() as db:
        _authorize_actor(db, actor_id)
        row = _get_action(db, action_id, actor_id)
        _require_active(db, row)
        draft = _json(row["draft"])
        documents = _pending_documents(db, row["id"])
        if row["kind"] == "register":
            before, after, expected = _review_register(db, draft, documents)
        else:
            before, after, detail = _review_edit(db, row, draft)
            expected, changes = detail
            if not changes and not documents:
                raise StaffConflict("There is nothing to change. Edit a field or add a document first.")
        db.execute(text("UPDATE public.staff_chat_actions SET state='review',before_snapshot=CAST(:before AS jsonb),after_snapshot=CAST(:after AS jsonb),expected_updated_at=:expected,revision=revision+1 WHERE id=:id"), {"before": json.dumps(before) if before else None, "after": json.dumps(after), "expected": expected, "id": row["id"]})
        db.commit()
        return {"action": get_action(action_id, actor_id)["action"], "after": after}


# --- Confirm and cancel --------------------------------------------------------------------------

def confirm_action(action_id, actor_id, values):
    values = _object(values)
    if set(values) - {"confirm", "revision", "password", "password_confirmation"}:
        raise StaffValidationError({"body": "Unsupported confirmation fields."})
    if values.get("confirm") is not True or type(values.get("revision")) is not int:
        raise StaffValidationError({"confirm": "Review and explicitly confirm this exact action."})
    with SessionLocal() as db:
        row = None
        try:
            _authorize_actor(db, actor_id)
            row = _get_action(db, action_id, actor_id)
            if row["state"] == "completed":
                if values["revision"] != row["revision"]:
                    raise StaffConflict("This confirmation does not match the completed action.")
                return {"staff": _json(row["result_snapshot"]), "replayed": True}
            _require_active(db, row)
            if row["state"] != "review" or values["revision"] != row["revision"]:
                raise StaffConflict("This review is stale. Review the action again.")
            draft = _json(row["draft"])
            if row["kind"] == "register":
                password = validate_password(values)
                registration = {**validate_registration_draft(draft), "password": password}
                documents = _pending_documents(db, row["id"])
                if any(t not in {d["doc_type"] for d in documents} for t in REQUIRED_DOCUMENT_TYPES):
                    raise StaffConflict("The four required documents must be uploaded before the account is created.")
                result_id = create_in_transaction(db, registration, actor_id, row["id"])
                _attach_pending_documents(db, row, result_id, actor_id)
                activate_when_documents_complete(db, actor_id, result_id)
            else:
                if "password" in values or "password_confirmation" in values:
                    raise StaffValidationError({"body": "Editing cannot change a password."})
                result_id = row["target_user_id"]
                update_in_transaction(db, result_id, validate_edit_draft(draft), row["expected_updated_at"], actor_id, row["id"])
                _attach_pending_documents(db, row, result_id, actor_id)
                activate_when_documents_complete(db, actor_id, result_id)
            # Read the committed operation's exact outcome in this transaction.
            # The receipt is reused even if a later action changes this account.
            result = _snapshot(get_staff_by_id(result_id, db=db))
            db.execute(text("UPDATE public.staff_chat_actions SET state='completed',result_user_id=:result,result_snapshot=CAST(:snapshot AS jsonb),completed_at=now(),draft='{}'::jsonb,before_snapshot=NULL,after_snapshot=NULL,expected_updated_at=NULL WHERE id=:id"), {"result": result_id, "snapshot": json.dumps(result), "id": row["id"]})
            db.commit()
        except IntegrityError as error:
            db.rollback()
            if row and row["kind"] == "register":
                raise DuplicateStaff("An account already uses this email address.") from error
            raise StaffConflict("The staff action could not be completed.") from error
        except Exception:
            db.rollback()
            raise
    return {"staff": result, "replayed": False}


def cancel_action(action_id, actor_id):
    with SessionLocal() as db:
        _authorize_actor(db, actor_id)
        row = _get_action(db, action_id, actor_id)
        if row["state"] == "completed":
            raise StaffConflict("A completed change cannot be cancelled.")
        if row["state"] in ("draft", "review"):
            db.execute(text(f"UPDATE public.staff_chat_actions SET state='cancelled',{_CLEARED} WHERE id=:id"), {"id": row["id"]})
            db.commit()
    purge_orphaned_documents()
    return {"cancelled": True}
