"""Shared request limits and validation helpers for the Flask API (#8).

Helpers raise ``RequestValidationError`` with a fixed, safe message and an
optional ``fields`` mapping. Messages never include raw exception text or
caller-supplied values, so controllers can return them directly in their
existing error shape.
"""

import math
import re
from datetime import date, timedelta

# Global request body limit. Kept well above the saved report snapshot cap
# (262144 bytes) so REPORT_TOO_LARGE still comes from the report service.
MAX_REQUEST_BODY_BYTES = 1024 * 1024

# #81: the staff document upload route alone may receive one file of up to
# 4 MB plus multipart overhead. The total stays under the ~4.5 MB Vercel
# function body cap. Every other route keeps MAX_REQUEST_BODY_BYTES.
MAX_DOCUMENT_FILE_BYTES = 4 * 1024 * 1024
MAX_DOCUMENT_UPLOAD_BODY_BYTES = MAX_DOCUMENT_FILE_BYTES + 64 * 1024
# Flask endpoint names (blueprint.view) allowed the upload limit. P3 must
# name its upload view exactly this; adding entries needs security review.
DOCUMENT_UPLOAD_ENDPOINTS = frozenset({"staff.upload_staff_document", "staff.chat_upload_document"})

# Plausible calendar window for any date accepted from a client.
MIN_REQUEST_DATE = date(2000, 1, 1)
MAX_REQUEST_DATE = date(2100, 12, 31)

_ISO_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


class RequestValidationError(ValueError):
    """A client request failed validation. ``fields`` maps names to messages."""

    def __init__(self, message, fields=None):
        super().__init__(message)
        self.message = message
        self.fields = fields or {}


def request_too_large_response():
    """Safe JSON body for the global 413 handler."""
    return {"error": {"code": "REQUEST_TOO_LARGE",
                      "message": "The request body is too large."}}


def is_document_upload_request(method, endpoint, mimetype):
    """True only for a multipart POST to an allowlisted document upload view."""
    return (method == "POST" and endpoint in DOCUMENT_UPLOAD_ENDPOINTS
            and mimetype == "multipart/form-data")


def body_limit_for_request(method, endpoint, mimetype):
    """The request body limit in bytes for this method, endpoint and type."""
    if is_document_upload_request(method, endpoint, mimetype):
        return MAX_DOCUMENT_UPLOAD_BODY_BYTES
    return MAX_REQUEST_BODY_BYTES


def length_required_response():
    """Safe JSON body when an upload arrives without a Content-Length."""
    return {"error": {"code": "LENGTH_REQUIRED",
                      "message": "Uploads must declare their size."}}


def require_json_object(body,message="A JSON object request body is required."):
    """Return ``body`` when it is a non-empty JSON object, else raise."""
    if not isinstance(body, dict) or not body:
        raise RequestValidationError(message)
    return body


def reject_unknown_fields(body, allowed):
    """Reject keys outside ``allowed`` without echoing them back."""
    unknown = set(body) - set(allowed)
    if unknown:
        raise RequestValidationError("The request contains unsupported fields.",
                                     {"body": "Unsupported fields were supplied."})
    return body


def validate_string(value, name, max_length, *, min_length=0, required=False,
                    strip=True):
    """Validate an optional/required string and return it (stripped)."""
    if value is None:
        if required:
            raise RequestValidationError(f"{name} is required", {name: "Required."})
        return None
    if not isinstance(value, str):
        raise RequestValidationError(f"{name} must be a string",
                                     {name: "Must be a string."})
    text = value.strip() if strip else value
    if len(text) > max_length:
        raise RequestValidationError(f"{name} must be at most {max_length} characters",
                                     {name: f"Must be at most {max_length} characters."})
    if len(text) < min_length:
        raise RequestValidationError(
            f"{name} must be at least {min_length} characters",
            {name: f"Must be at least {min_length} characters."})
    return text


def validate_integer(value, name, minimum, maximum, *, allow_numeric_string=False):
    """Validate an integer within bounds. Booleans and fractions are rejected."""
    error = RequestValidationError(
        f"{name} must be a whole number from {minimum} to {maximum}",
        {name: f"Must be a whole number from {minimum} to {maximum}."})
    if isinstance(value, bool):
        raise error
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    elif isinstance(value, str) and allow_numeric_string and re.fullmatch(r"[+-]?\d{1,18}", value.strip()):
        value = int(value.strip())
    if not isinstance(value, int) or not minimum <= value <= maximum:
        raise error
    return value


def validate_number(value, name, minimum, maximum):
    """Validate a finite real number within bounds (booleans rejected)."""
    error = RequestValidationError(
        f"{name} must be a number from {minimum} to {maximum}",
        {name: f"Must be a number from {minimum} to {maximum}."})
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise error
    if not math.isfinite(value) or not minimum <= value <= maximum:
        raise error
    return value


def parse_iso_date(value, name="date", *, minimum=MIN_REQUEST_DATE,
                   maximum=MAX_REQUEST_DATE):
    """Parse a strict YYYY-MM-DD string within the supported calendar window."""
    error = RequestValidationError(f"{name} must be a valid ISO date",
                                   {name: "Must use YYYY-MM-DD format."})
    if not isinstance(value, str) or not _ISO_DATE_RE.fullmatch(value):
        raise error
    try:
        parsed = date.fromisoformat(value)
    except ValueError as exc:
        raise error from exc
    if not minimum <= parsed <= maximum:
        raise RequestValidationError(f"{name} is outside the supported date range",
                                     {name: "Outside the supported date range."})
    return parsed


def validate_date_range(start, end, max_days):
    """Require start <= end and an inclusive span of at most ``max_days`` days."""
    if start > end:
        raise RequestValidationError("The start date must not be after the end date")
    if end - start > timedelta(days=max_days - 1):
        raise RequestValidationError(f"The date range must not exceed {max_days} days")
    return start, end


def query_integer(args, name, *, default=None, minimum, maximum):
    """Read an optional integer query parameter; malformed input raises."""
    raw = args.get(name)
    if raw is None or raw == "":
        return default
    if len(raw) > 18:
        raise RequestValidationError(f"{name} must be a whole number",
                                     {name: "Must be a whole number."})
    return validate_integer(raw, name, minimum, maximum, allow_numeric_string=True)


def query_choice(args, name, choices, *, default=None):
    """Read an optional query parameter restricted to ``choices``."""
    raw = args.get(name, default)
    if raw not in choices:
        listed = ", ".join(str(choice) for choice in choices)
        raise RequestValidationError(f"{name} must be one of: {listed}",
                                     {name: f"Must be one of: {listed}."})
    return raw
