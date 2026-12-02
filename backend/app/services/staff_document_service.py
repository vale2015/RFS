"""#81 P3: staff document metadata, uploads, signed URLs and replacement.

Management only. Files are validated by the P2 validator before anything is
stored, then written to the private bucket through the P2 storage client.
Responses and audit rows never carry a storage key, filename, file content or
signed URL (the URL is returned once to the requesting Management user).
A replacement supersedes the old document; nothing is overwritten or deleted.
"""
import logging
import uuid

from sqlalchemy import text

from app.db.dbcon import SessionLocal
from app.services import document_storage_service as storage
from app.services import staff_audit_events as events
from app.services.permission_service import MANAGE_STAFF_DOCUMENTS, VIEW_OWN_DOCUMENTS
from app.services.staff_profile_service import _audit_event, _authorize
from app.services.staff_retention import DOCUMENT_RETENTION_YEARS, add_years
from app.services.staff_service import (
    StaffConflict, StaffNotFound, activate_when_documents_complete, completeness_flags)
from app.services.staff_validation_service import StaffValidationError

logger = logging.getLogger(__name__)
_EXTENSIONS = {"application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png"}
INLINE_CONTENT_TYPES = frozenset({"application/pdf", "image/jpeg", "image/png"})  # #87: viewable in the browser


class DocumentNotFound(LookupError):
    pass


class DocumentConflict(StaffConflict):
    pass


def get_storage_client():
    """The server-side client; tests replace this with a fake."""
    return storage.storage_client_from_env()


def _public_document(row):
    return {"id": str(row["id"]), "doc_type": row["doc_type"], "state": row["state"],
            "content_type": row["content_type"], "size_bytes": row["size_bytes"],
            "uploaded_at": row["uploaded_at"].isoformat() if row.get("uploaded_at") else None}


def _require_user(db, user_id):
    if not db.execute(text("SELECT id FROM public.users WHERE id=:id FOR UPDATE"), {"id": user_id}).first():
        raise StaffNotFound("Staff account not found.")


def list_documents(user_id, actor_id):
    """Metadata only (type, state, date, size); never a URL or a filename."""
    with SessionLocal() as db:
        _authorize(db, actor_id, MANAGE_STAFF_DOCUMENTS)
        if not db.execute(text("SELECT 1 FROM public.users WHERE id=:id"), {"id": user_id}).first():
            raise StaffNotFound("Staff account not found.")
        rows = db.execute(text("""SELECT id,doc_type,state,content_type,size_bytes,uploaded_at
            FROM public.staff_documents WHERE user_id=:id AND state IN ('stored','superseded')
            ORDER BY doc_type,uploaded_at DESC"""), {"id": user_id}).mappings().all()
        documents = [_public_document(dict(row)) for row in rows]
        stored = {d["doc_type"] for d in documents if d["state"] == "stored"}
        flags = completeness_flags(True, stored)
        return {"documents": documents, "missing_documents": flags["missing_documents"],
                "contract_outstanding": flags["contract_outstanding"]}


def store_document(user_id, doc_type, data, validated, actor_id, supersedes_id=None, client=None):
    """Store one validated file; replace the current one only when named.

    The object is written inside the open transaction, after every check, and
    removed again if the database step fails, so a failure leaves no orphan.
    """
    client = client or get_storage_client()
    key = storage.new_storage_key()
    uploaded = False
    with SessionLocal() as db:
        try:
            _authorize(db, actor_id, MANAGE_STAFF_DOCUMENTS)
            _require_user(db, user_id)
            current = db.execute(text("""SELECT id FROM public.staff_documents
                WHERE user_id=:id AND doc_type=:doc_type AND state='stored' FOR UPDATE"""),
                                 {"id": user_id, "doc_type": doc_type}).mappings().first()
            if current and str(current["id"]) != str(supersedes_id or ""):
                raise DocumentConflict("A current document of this type exists. Replace it explicitly.")
            if supersedes_id and not current:
                raise DocumentConflict("The document to replace is not the current one.")
            end = db.execute(text("SELECT employment_end_date FROM public.staff_profiles WHERE user_id=:id"),
                             {"id": user_id}).scalar()
            retention = add_years(end, DOCUMENT_RETENTION_YEARS[doc_type]) if end else None
            document_id = str(uuid.uuid4())
            if current:  # supersede first: the unique index allows one stored row per type
                db.execute(text("UPDATE public.staff_documents SET state='superseded' WHERE id=:id"), {"id": current["id"]})
            client.upload(key, data, validated.content_type)
            uploaded = True
            db.execute(text("""INSERT INTO public.staff_documents(id,user_id,doc_type,state,storage_key,content_type,
                size_bytes,sha256,original_filename,uploaded_by,retention_until)
                VALUES(:id,:user_id,:doc_type,'stored',:key,:content_type,:size,:sha,:filename,:actor,:retention)"""),
                       {"id": document_id, "user_id": user_id, "doc_type": doc_type, "key": key,
                        "content_type": validated.content_type, "size": validated.size_bytes,
                        "sha": validated.sha256, "filename": validated.filename, "actor": actor_id,
                        "retention": retention})
            _audit_event(db, actor_id, user_id, events.STAFF_DOCUMENT_UPLOADED, document_id=document_id,
                         doc_type=doc_type, content_type=validated.content_type, size_bytes=validated.size_bytes)
            if current:
                _audit_event(db, actor_id, user_id, events.STAFF_DOCUMENT_SUPERSEDED,
                             document_id=str(current["id"]), doc_type=doc_type, replaced_by=document_id)
            row = db.execute(text("""SELECT id,doc_type,state,content_type,size_bytes,uploaded_at
                FROM public.staff_documents WHERE id=:id"""), {"id": document_id}).mappings().first()
            activated = activate_when_documents_complete(db, actor_id, user_id)  # same transaction (PM Q1)
            db.commit()
            return {"document": _public_document(dict(row)), "account_activated": activated}
        except Exception:
            db.rollback()
            if uploaded:
                try:
                    client.delete([key])
                except storage.DocumentStorageError:
                    logger.error("A stored document could not be cleaned up after a failed write.")
            raise


def issue_document_url(user_id, document_id, actor_id, client=None, inline=False):
    """Issue a 60-second URL (attachment, or inline when ``inline``) for a current document, with an audit row.

    The audit row is committed before the URL is returned, so a failed audit
    write returns nothing.
    """
    return _issue_url(MANAGE_STAFF_DOCUMENTS, user_id, document_id, actor_id, client, inline)


def _issue_url(permission, user_id, document_id, actor_id, client, inline=False):
    client = client or get_storage_client()
    with SessionLocal() as db:
        try:
            _authorize(db, actor_id, permission)
            row = db.execute(text("""SELECT id,doc_type,content_type,storage_key FROM public.staff_documents
                WHERE id=:id AND user_id=:user_id AND state='stored'"""),
                             {"id": str(document_id), "user_id": user_id}).mappings().first()
            if not row:
                raise DocumentNotFound("Document not found.")
            if inline and row["content_type"] not in INLINE_CONTENT_TYPES:
                raise StaffValidationError({"mode": "This file type cannot be viewed in the browser. Download it instead."})
            name = row["doc_type"] + _EXTENSIONS[row["content_type"]]
            if inline:
                signed = client.create_signed_url(row["storage_key"], name, inline=True)
            else:
                signed = client.create_signed_url(row["storage_key"], name)
            _audit_event(db, actor_id, user_id, events.STAFF_DOCUMENT_URL_ISSUED, document_id=str(row["id"]),
                         doc_type=row["doc_type"], expires_in=signed["expires_in"],
                         mode="view" if inline else None)
            db.commit()
            return {"document_id": str(row["id"]), "url": signed["url"], "expires_in": signed["expires_in"]}
        except Exception:
            db.rollback()
            raise


def list_own_documents(actor_id):
    """#84: the caller's own current documents, metadata only. The id is the session user's, never a request value."""
    with SessionLocal() as db:
        _authorize(db, actor_id, VIEW_OWN_DOCUMENTS)
        rows = db.execute(text("""SELECT id,doc_type,state,content_type,size_bytes,uploaded_at
            FROM public.staff_documents WHERE user_id=:id AND state='stored'
            ORDER BY doc_type,uploaded_at DESC"""), {"id": actor_id}).mappings().all()
        documents = [_public_document(dict(row)) for row in rows]
        # #85: the same required-document rule as the Management staff list.
        stored = {d["doc_type"] for d in documents}
        return {"documents": documents, "missing_documents": completeness_flags(True, stored)["missing_documents"]}


def issue_own_document_url(document_id, actor_id, client=None, inline=False):
    """#84: a 60-second link, only for the caller's own stored document (else DocumentNotFound), audited."""
    return _issue_url(VIEW_OWN_DOCUMENTS, actor_id, document_id, actor_id, client, inline)

