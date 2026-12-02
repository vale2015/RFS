"""#81 P3 controllers: complete-profile, documents and the audited sensitive view."""
import uuid

from flask import g, request

from app.controllers.staff_controller import _json_body, _respond
from app.controllers.staff_payroll_controller import parse_view_mode
from app.services.staff_audit_events import DOCUMENT_TYPES
from app.services.staff_document_service import issue_document_url, list_documents, store_document
from app.services.staff_profile_service import SENSITIVE_VIEW_FIELDS, complete_staff_profile, view_sensitive_fields
from app.services.staff_profile_validation import PROFILE_FIELDS, VERSION_FIELD, validate_profile_completion
from app.services.staff_validation_service import StaffValidationError
from app.utils.file_validation import MAX_DOCUMENT_BYTES, validate_document_upload

COMPLETE_FIELDS = PROFILE_FIELDS + ("staff_role_id", VERSION_FIELD)
UPLOAD_FORM_FIELDS = {"doc_type", "supersedes"}


def complete_profile_controller(user_id):
    def action():
        values, version = validate_profile_completion(_json_body(COMPLETE_FIELDS))
        return complete_staff_profile(user_id, values, version, g.current_user["id"])
    return _respond(action)


def sensitive_view_controller(user_id):
    def action():
        body = _json_body(("fields",))
        fields = body.get("fields")
        valid = (isinstance(fields, list) and 0 < len(fields) <= len(SENSITIVE_VIEW_FIELDS)
                 and all(isinstance(f, str) for f in fields) and len(set(fields)) == len(fields)
                 and set(fields) <= set(SENSITIVE_VIEW_FIELDS))
        if not valid:
            raise StaffValidationError({"fields": "Choose one or more sensitive fields to view."})
        return view_sensitive_fields(user_id, fields, g.current_user["id"])
    return _respond(action)


def documents_controller(user_id):
    return _respond(lambda: list_documents(user_id, g.current_user["id"]))


def document_url_controller(user_id, document_id):
    return _respond(lambda: issue_document_url(user_id, document_id, g.current_user["id"], inline=parse_view_mode()))


def upload_controller(user_id):
    def action():
        files = request.files.getlist("file")
        if (request.mimetype != "multipart/form-data" or len(files) != 1 or set(request.files) != {"file"}
                or not set(request.form) <= UPLOAD_FORM_FIELDS):
            raise StaffValidationError({"body": "Send one file and a document type as a multipart upload."})
        doc_type = request.form.get("doc_type")
        if doc_type not in DOCUMENT_TYPES:
            raise StaffValidationError({"doc_type": "Choose a supported document type."})
        supersedes = request.form.get("supersedes")
        if supersedes:
            try:
                supersedes = str(uuid.UUID(supersedes))
            except ValueError:
                raise StaffValidationError({"supersedes": "Invalid document identifier."}) from None
        upload = files[0]
        data = upload.stream.read(MAX_DOCUMENT_BYTES + 1)
        validated = validate_document_upload(data, upload.mimetype, upload.filename)
        return store_document(user_id, doc_type, data, validated, g.current_user["id"], supersedes or None)
    return _respond(action, 201)
