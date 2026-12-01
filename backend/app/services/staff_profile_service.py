"""#81 P3: transactional staff account + profile writes and the audited sensitive view.

Create, edit and complete-profile write ``users`` and ``staff_profiles`` in
one transaction. System access (``users.role``) is always derived from the
chosen job role; it is never supplied by the client. Responses mask personal
data with the P2 helpers, and the audit trail records field names only.
"""
from datetime import date
from decimal import Decimal

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from werkzeug.security import generate_password_hash

from app.db.dbcon import SessionLocal
from app.services import staff_audit_events as events
from app.services.permission_service import (
    MANAGE_STAFF_ACCOUNTS, STATUS_ACTIVE, STATUS_INACTIVE, STATUS_INVITED, VIEW_STAFF_SENSITIVE_DATA,
    RoleAssignmentError, RoleAssignmentForbidden, access_level_for_job_role,
    authorize_role_assignment, has_permission)
from app.services.staff_profile_validation import check_profile_consistency
from app.services.staff_retention import set_retention_on_deactivation
from app.services.staff_service import (
    DuplicateStaff, StaffConflict, StaffNotFound, StaleStaff, _active_manager_count, _audit,
    _lock_manager_membership, activate_when_documents_complete, attach_profile_flags, get_staff_by_id)
from app.services.staff_validation_service import StaffValidationError
from app.utils.sensitive_data import SENSITIVE_PROFILE_FIELDS, changed_field_names, mask_profile

PROFILE_COLUMNS = ("given_name", "family_name", "date_of_birth", "passport_number", "address_line1",
                   "address_line2", "city", "postcode", "country", "start_date", "salary_type",
                   "salary_amount", "probation_months")
_SELECT_PROFILE = ("SELECT " + ",".join(PROFILE_COLUMNS) +
                   ",employment_end_date FROM public.staff_profiles WHERE user_id=:id")
SENSITIVE_VIEW_FIELDS = tuple(sorted(SENSITIVE_PROFILE_FIELDS))


class StaffForbidden(PermissionError):
    """The actor lacks an active Management account or the needed permission."""


def _authorize(db, actor_id, permission):
    """Re-check the actor inside the transaction; returns the actor mapping."""
    actor = db.execute(text("SELECT id,role,status FROM public.users WHERE id=:id FOR SHARE"),
                       {"id": actor_id}).mappings().first()
    if not actor or actor["status"] != STATUS_ACTIVE or not has_permission(dict(actor), permission):
        raise StaffForbidden("You do not have permission to perform this action.")
    return dict(actor)


def _job_role(db, role_id):
    """Load a selectable job role and derive its access level, failing closed."""
    row = db.execute(text("""SELECT id,role_name,department,branch,area,access_level,is_active
        FROM public.staff_roles WHERE id=:id"""), {"id": role_id}).mappings().first()
    message = "Choose an available job role."
    if not row or not row["is_active"]:
        raise StaffValidationError({"staff_role_id": message})
    role = dict(row)
    try:
        return role, access_level_for_job_role(role)
    except ValueError:
        raise StaffValidationError({"staff_role_id": message}) from None


def _authorize_assignment(actor, db, current_access, status, role):
    try:
        return authorize_role_assignment(actor, target_current_access=current_access, target_status=status,
                                         new_job_role=role, active_manager_count=_active_manager_count(db))
    except RoleAssignmentForbidden as error:
        raise StaffForbidden(str(error)) from None
    except RoleAssignmentError as error:
        raise StaffConflict(str(error)) from None


def _full_name(profile):
    name = f"{profile['given_name']} {profile['family_name']}"
    if len(name) > 120:
        raise StaffValidationError({"family_name": "The full name must be at most 120 characters."})
    return name


def _iso(value):
    if isinstance(value, Decimal):
        return format(value, "f")
    return value.isoformat() if isinstance(value, date) else value


def public_profile(row):
    """A profile row as the API returns it: sensitive values masked."""
    if not row:
        return None
    masked = mask_profile({key: row[key] for key in (*PROFILE_COLUMNS, "employment_end_date") if key in row})
    return {key: _iso(value) for key, value in masked.items()}


def _detail(db, user_id):
    staff = get_staff_by_id(user_id, db)
    if not staff:
        raise StaffNotFound("Staff account not found.")
    staff = attach_profile_flags(db, [dict(staff)])[0]
    profile = db.execute(text(_SELECT_PROFILE), {"id": user_id}).mappings().first()
    staff["profile"] = public_profile(profile)
    staff["row_version"] = staff["updated_at"].isoformat() if staff.get("updated_at") else None
    return staff


def get_staff_detail(user_id, actor_id):
    with SessionLocal() as db:
        _authorize(db, actor_id, MANAGE_STAFF_ACCOUNTS)
        return _detail(db, user_id)


def _audit_event(db, actor_id, user_id, action, **metadata):
    _audit(db, actor_id, user_id, action, events.build_audit_metadata(action, **metadata))


def _written_field_names(values):
    return sorted(set(values) & events.PROFILE_FIELD_NAMES)


def create_in_transaction(db, values, actor_id, action_id=None):
    """Create the account, profile and audit rows inside the caller's transaction; returns the user id."""
    _lock_manager_membership(db)
    actor = _authorize(db, actor_id, MANAGE_STAFF_ACCOUNTS)
    role, access = _job_role(db, values["staff_role_id"])
    profile = {key: values.get(key) for key in PROFILE_COLUMNS}
    check_profile_consistency(profile, role)
    _authorize_assignment(actor, db, access, STATUS_INVITED, role)
    try:
        user_id = db.execute(text("""INSERT INTO public.users(full_name,email,password_hash,role,status,staff_role_id,
            invited_by,invited_at,activated_at,session_version,updated_at)
            VALUES(:name,:email,:password,:role,'invited',:staff_role,:actor,now(),NULL,1,now()) RETURNING id"""),
            {"name": _full_name(profile), "email": values["email"],
             "password": generate_password_hash(values["password"]), "role": access,
             "staff_role": role["id"], "actor": actor_id}).first()[0]
    except IntegrityError as error:
        raise DuplicateStaff("An account already uses this email address.") from error
    db.execute(text("""INSERT INTO public.staff_profiles(user_id,""" + ",".join(PROFILE_COLUMNS) +
                    """,created_by,updated_by) VALUES(:user_id,""" + ",".join(":" + c for c in PROFILE_COLUMNS) +
                    """,:actor,:actor)"""), {**profile, "user_id": user_id, "actor": actor_id})
    _audit(db, actor_id, user_id, "staff_registered", {"chat_action_id": str(action_id)} if action_id else None)
    _audit_event(db, actor_id, user_id, events.STAFF_PROFILE_CREATED,
                 fields=_written_field_names({**profile, "email": 1, "staff_role_id": 1}), chat_action_id=action_id)
    return user_id


def create_staff_with_profile(values, actor_id):
    """Create the account, its profile and audit rows in one transaction."""
    with SessionLocal() as db:
        try:
            user_id = create_in_transaction(db, values, actor_id)
            result = _detail(db, user_id)
            db.commit()
            return {"staff": result}
        except Exception:
            db.rollback()
            raise


def _lock_user_for_edit(db, user_id, version):
    user = db.execute(text("SELECT id,role,status,staff_role_id,updated_at FROM public.users WHERE id=:id FOR UPDATE"),
                      {"id": user_id}).mappings().first()
    if not user:
        raise StaffNotFound("Staff account not found.")
    if user["updated_at"] != version:
        raise StaleStaff("This account changed since review. Start the edit again.")
    return dict(user)


def _write_user(db, user_id, name, role, access):
    db.execute(text("""UPDATE public.users SET full_name=:name,staff_role_id=:staff_role,role=:role,
        updated_at=GREATEST(now(),updated_at + interval '1 microsecond') WHERE id=:id"""),
               {"name": name, "staff_role": role["id"], "role": access, "id": user_id})


def update_in_transaction(db, user_id, values, version, actor_id, action_id=None):
    """Apply a partial edit inside the caller's transaction; returns the changed field names (empty: no write)."""
    _lock_manager_membership(db)
    actor = _authorize(db, actor_id, MANAGE_STAFF_ACCOUNTS)
    user = _lock_user_for_edit(db, user_id, version)
    current = db.execute(text(_SELECT_PROFILE + " FOR UPDATE"), {"id": user_id}).mappings().first()
    if not current:
        raise StaffConflict("Complete this account's profile before editing it.")
    end_date = current["employment_end_date"]
    current = {key: current[key] for key in PROFILE_COLUMNS}
    merged = {**current, **{key: values[key] for key in PROFILE_COLUMNS if key in values}}
    role, access = _job_role(db, values.get("staff_role_id", user["staff_role_id"]))
    check_profile_consistency({**merged, "employment_end_date": end_date}, role)
    _authorize_assignment(actor, db, user["role"], user["status"], role)
    changed = changed_field_names(current, merged)
    if role["id"] != user["staff_role_id"]:
        changed.append("staff_role_id")
    if not changed:
        return []
    if set(changed) & {"given_name", "family_name"}:
        changed.append("full_name")
    if set(changed) - {"staff_role_id", "full_name"}:
        assignments = ",".join(f"{c}=:{c}" for c in PROFILE_COLUMNS if merged[c] != current[c])
        db.execute(text(f"UPDATE public.staff_profiles SET {assignments},updated_by=:actor,updated_at=now() WHERE user_id=:id"),
                   {**{c: merged[c] for c in PROFILE_COLUMNS if merged[c] != current[c]}, "actor": actor_id, "id": user_id})
    _write_user(db, user_id, _full_name(merged), role, access)
    _audit_event(db, actor_id, user_id, events.STAFF_PROFILE_UPDATED, fields=_written_field_names(changed),
                 chat_action_id=action_id)
    return changed


def update_staff_profile(user_id, values, version, actor_id):
    """Apply a partial edit; the whole merged profile is re-validated."""
    with SessionLocal() as db:
        try:
            changed = update_in_transaction(db, user_id, values, version, actor_id)
            result = _detail(db, user_id)
            if changed:
                db.commit()
            else:
                db.rollback()
            return {"staff": result}
        except Exception:
            db.rollback()
            raise


def complete_staff_profile(user_id, values, version, actor_id):
    """Add the profile of an existing account (pre-#81 accounts show Profile incomplete)."""
    with SessionLocal() as db:
        try:
            _lock_manager_membership(db)
            actor = _authorize(db, actor_id, MANAGE_STAFF_ACCOUNTS)
            user = _lock_user_for_edit(db, user_id, version)
            if db.execute(text("SELECT 1 FROM public.staff_profiles WHERE user_id=:id"), {"id": user_id}).first():
                raise StaffConflict("This account already has a profile. Edit it instead.")
            role, access = _job_role(db, values["staff_role_id"])
            profile = {key: values.get(key) for key in PROFILE_COLUMNS}
            check_profile_consistency(profile, role)
            _authorize_assignment(actor, db, user["role"], user["status"], role)
            db.execute(text("""INSERT INTO public.staff_profiles(user_id,""" + ",".join(PROFILE_COLUMNS) +
                            """,created_by,updated_by) VALUES(:user_id,""" + ",".join(":" + c for c in PROFILE_COLUMNS) +
                            """,:actor,:actor)"""), {**profile, "user_id": user_id, "actor": actor_id})
            _write_user(db, user_id, _full_name(profile), role, access)
            if user["status"] == STATUS_INACTIVE:  # keep the retention fields consistent with deactivation
                set_retention_on_deactivation(db, user_id)
            _audit_event(db, actor_id, user_id, events.STAFF_PROFILE_CREATED,
                         fields=_written_field_names({**profile, "staff_role_id": 1}))
            activate_when_documents_complete(db, actor_id, user_id)
            result = _detail(db, user_id)
            db.commit()
            return {"staff": result}
        except Exception:
            db.rollback()
            raise


def view_sensitive_fields(user_id, fields, actor_id):
    """Return the requested unmasked fields after recording who asked for which.

    The audit row is committed before any value is returned, so a failed
    audit write returns nothing.
    """
    with SessionLocal() as db:
        try:
            _authorize(db, actor_id, VIEW_STAFF_SENSITIVE_DATA)
            row = db.execute(text(_SELECT_PROFILE + " FOR SHARE"), {"id": user_id}).mappings().first()
            if not row:
                raise StaffNotFound("Staff account not found.")
            _audit_event(db, actor_id, user_id, events.STAFF_SENSITIVE_VIEWED, fields=sorted(fields))
            db.commit()
            return {"user_id": user_id, "fields": {name: _iso(row[name]) for name in sorted(fields)}}
        except Exception:
            db.rollback()
            raise

