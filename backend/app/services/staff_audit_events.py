"""Audit event schema for #81 staff profiles and documents (P2).

Events are written to ``staff_account_audit(action, metadata jsonb)``.
Metadata records field names, document identifiers and types only, never
personal values, file contents, filenames, storage keys or signed URLs.
``build_audit_metadata`` validates every key and value against this schema,
so a caller cannot smuggle a value into the audit trail by mistake.
"""

import re

STAFF_PROFILE_CREATED = "staff_profile_created"
STAFF_PROFILE_UPDATED = "staff_profile_updated"
STAFF_SENSITIVE_VIEWED = "staff_sensitive_viewed"
STAFF_DOCUMENT_UPLOADED = "staff_document_uploaded"
STAFF_DOCUMENT_URL_ISSUED = "staff_document_url_issued"
STAFF_DOCUMENT_SUPERSEDED = "staff_document_superseded"
STAFF_DOCUMENT_DELETED = "staff_document_deleted"
STAFF_PAYSLIP_VIEWED = "staff_payslip_viewed"  # #84: Management downloading another person's payslip

# #88: holiday requests. Metadata holds the request id, dates and days only; the note and reject reason stay in the table.
HOLIDAY_REQUESTED = "holiday_requested"
HOLIDAY_CANCELLED = "holiday_cancelled"
HOLIDAY_APPROVED = "holiday_approved"
HOLIDAY_REJECTED = "holiday_rejected"

DOCUMENT_TYPES = ("passport", "right_to_work", "tax_number", "employment_contract", "cv")
DOCUMENT_CONTENT_TYPES = ("application/pdf", "image/jpeg", "image/png")
AUDIT_SOURCES = ("chat",)  # #85: a payslip view or download started from the chatbot
VIEW_MODES = ("view",)  # #87: an in-browser view, recorded apart from a download
DOCUMENT_DELETE_REASONS = ("draft_cancelled", "draft_expired", "retention", "management")

# Field names that may appear in a ``fields`` list (names only, never values).
PROFILE_FIELD_NAMES = frozenset({
    "given_name", "family_name", "full_name", "email", "staff_role_id",
    "date_of_birth", "passport_number", "address_line1", "address_line2",
    "city", "postcode", "country", "start_date", "salary_type",
    "salary_amount", "probation_months", "employment_end_date",
})

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def _field_names(value):
    if not isinstance(value, (list, tuple, set, frozenset)) or not value:
        raise ValueError("Audit fields must be a non-empty list of field names.")
    names = sorted(set(value))
    if any(name not in PROFILE_FIELD_NAMES for name in names):
        raise ValueError("Audit fields contain an unsupported name.")
    return names


def _uuid(value):
    text = str(value or "").lower()
    if not _UUID.fullmatch(text):
        raise ValueError("Audit identifier must be a UUID.")
    return text


_MONTH = re.compile(r"20\d{2}-(0[1-9]|1[0-2])")


def _month(value):
    if not isinstance(value, str) or not _MONTH.fullmatch(value):
        raise ValueError("Audit month must be YYYY-MM.")
    return value


def _choice(options):
    def check(value):
        if value not in options:
            raise ValueError("Audit value is not an allowed option.")
        return value
    return check


def _bounded_int(minimum, maximum):
    def check(value):
        if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
            raise ValueError("Audit number is out of range.")
        return value
    return check


_DOC_TYPE = _choice(DOCUMENT_TYPES)


def _iso_date(value):
    if not isinstance(value, str) or not re.fullmatch(r"20\d{2}-\d{2}-\d{2}", value):
        raise ValueError("Audit date must be YYYY-MM-DD.")
    return value


def _half_days(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0.5 <= value <= 25 or value * 2 != int(value * 2):
        raise ValueError("Audit days must be a half-day count from 0.5 to 25.")
    return value


_HOLIDAY_KEYS = {"request_id": _bounded_int(1, 2**53), "start_date": _iso_date, "end_date": _iso_date, "days": _half_days}

# action -> (required keys, optional keys); every key maps to a validator.
AUDIT_EVENT_SCHEMA = {
    STAFF_PROFILE_CREATED: ({"fields": _field_names}, {"chat_action_id": _uuid}),
    STAFF_PROFILE_UPDATED: ({"fields": _field_names}, {"chat_action_id": _uuid}),
    STAFF_SENSITIVE_VIEWED: ({"fields": _field_names}, {}),
    STAFF_DOCUMENT_UPLOADED: (
        {"document_id": _uuid, "doc_type": _DOC_TYPE,
         "content_type": _choice(DOCUMENT_CONTENT_TYPES),
         "size_bytes": _bounded_int(1, 4 * 1024 * 1024)},
        {"chat_action_id": _uuid}),
    STAFF_DOCUMENT_URL_ISSUED: (
        {"document_id": _uuid, "doc_type": _DOC_TYPE, "expires_in": _bounded_int(1, 60)},
        {"mode": _choice(VIEW_MODES)}),  # #87: absent means a download
    STAFF_DOCUMENT_SUPERSEDED: (
        {"document_id": _uuid, "doc_type": _DOC_TYPE, "replaced_by": _uuid}, {}),
    STAFF_DOCUMENT_DELETED: (
        {"document_id": _uuid, "doc_type": _DOC_TYPE,
         "reason": _choice(DOCUMENT_DELETE_REASONS)},
        {"chat_action_id": _uuid}),
    HOLIDAY_REQUESTED: (dict(_HOLIDAY_KEYS), {}),
    HOLIDAY_CANCELLED: (dict(_HOLIDAY_KEYS), {}),
    HOLIDAY_APPROVED: (dict(_HOLIDAY_KEYS), {}),
    HOLIDAY_REJECTED: (dict(_HOLIDAY_KEYS), {}),
    STAFF_PAYSLIP_VIEWED: ({"month": _month}, {"mode": _choice(VIEW_MODES), "source": _choice(AUDIT_SOURCES)}),
}
STAFF_AUDIT_ACTIONS = frozenset(AUDIT_EVENT_SCHEMA)


def build_audit_metadata(action, **metadata):
    """Return validated metadata for ``action`` or raise ``ValueError``.

    Error messages are fixed and never include the rejected value.
    """
    if action not in AUDIT_EVENT_SCHEMA:
        raise ValueError("Unsupported audit action.")
    required, optional = AUDIT_EVENT_SCHEMA[action]
    if set(metadata) - set(required) - set(optional):
        raise ValueError("Audit metadata contains an unsupported key.")
    if set(required) - set(metadata):
        raise ValueError("Audit metadata is missing a required key.")
    result = {}
    for key, value in metadata.items():
        if key in optional and value is None:
            continue
        validator = required.get(key) or optional[key]
        result[key] = validator(value)
    return result
