"""#81 P3: server-side validation of personal and employment fields.

Every mandatory field is validated here whatever the client did. Messages are
fixed text and never echo the rejected value. Dates are strict YYYY-MM-DD.
"""
import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from app.services.staff_validation_service import (
    EMAIL_RE, MAX_EMAIL_LENGTH, StaffValidationError, validate_password)

MIN_AGE_AT_START = 16  # plan section 2.2 (assumption; the PM may override)
MIN_DATE_OF_BIRTH = date(1900, 1, 2)  # the database CHECK is > 1900-01-01
MIN_START_DATE = date(2000, 1, 1)
MAX_START_DAYS_AHEAD = 366
MAX_HOURLY_AMOUNT = Decimal("500.00")
MAX_ANNUAL_AMOUNT = Decimal("1000000.00")
MAX_SALARY_AMOUNT = Decimal("9999999.99")
SALARY_HOURLY = "hourly"
SALARY_FIXED = "fixed"
SALARY_TYPES = (SALARY_HOURLY, SALARY_FIXED)
MANAGEMENT_BRANCH = "Management"

REQUIRED_PROFILE_FIELDS = (
    "given_name", "family_name", "date_of_birth", "passport_number", "address_line1",
    "city", "postcode", "start_date", "salary_type", "salary_amount", "probation_months")
OPTIONAL_PROFILE_FIELDS = ("address_line2", "country")
PROFILE_FIELDS = REQUIRED_PROFILE_FIELDS + OPTIONAL_PROFILE_FIELDS
VERSION_FIELD = "expected_updated_at"

_ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
_NAME = re.compile(r"[^\W\d_]+(?:[ '’.\-][^\W\d_]+)*\.?")
_PASSPORT = re.compile(r"[A-Z0-9]{5,20}")
_GENERIC_POSTCODE = re.compile(r"[A-Z0-9][A-Z0-9 \-]{1,18}[A-Z0-9]")
_UK_POSTCODE = re.compile(r"[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}")
_COUNTRY = re.compile(r"[A-Z]{2}")
_CONTROL = re.compile("[\x00-\x1f\x7f-\x9f​-‏‪-‮⁦-⁩﻿]")


def _text(value, max_length, *, min_length=1):
    if not isinstance(value, str):
        return None, "Enter text."
    if _CONTROL.search(value):
        return None, "Contains characters that are not allowed."
    cleaned = " ".join(value.split())
    if len(cleaned) < min_length:
        return None, "This field is required."
    if len(cleaned) > max_length:
        return None, f"Must be at most {max_length} characters."
    return cleaned, None


def _name(value):
    cleaned, error = _text(value, 100)
    if error:
        return None, error
    if not _NAME.fullmatch(cleaned):
        return None, "Use letters, spaces, hyphens, apostrophes and full stops only."
    return cleaned, None


def parse_iso_date(value):
    """Parse a strict YYYY-MM-DD string (or a ``date``); ``None`` if invalid."""
    if isinstance(value, datetime):
        return None
    if isinstance(value, date):
        return value
    if not isinstance(value, str) or not _ISO_DATE.fullmatch(value.strip()):
        return None
    try:
        return date.fromisoformat(value.strip())
    except ValueError:
        return None


def _date_of_birth(value, today):
    parsed = parse_iso_date(value)
    if parsed is None:
        return None, "Use the format YYYY-MM-DD."
    if parsed < MIN_DATE_OF_BIRTH or parsed >= today:
        return None, "Enter a valid date of birth."
    return parsed, None


def _start_date(value, today):
    parsed = parse_iso_date(value)
    if parsed is None:
        return None, "Use the format YYYY-MM-DD."
    if parsed < MIN_START_DATE or (parsed - today).days > MAX_START_DAYS_AHEAD:
        return None, "Enter a realistic start date."
    return parsed, None


def _passport(value):
    if not isinstance(value, str):
        return None, "Enter text."
    cleaned = "".join(value.split()).upper()
    if not _PASSPORT.fullmatch(cleaned):
        return None, "Use 5 to 20 letters and digits."
    return cleaned, None


def _postcode(value):
    cleaned, error = _text(value, 20)
    if error:
        return None, error
    cleaned = cleaned.upper()
    if not _GENERIC_POSTCODE.fullmatch(cleaned):
        return None, "Enter a valid postcode."
    compact = cleaned.replace(" ", "")
    spaced = compact[:-3] + " " + compact[-3:]
    return (spaced if _UK_POSTCODE.fullmatch(spaced) else cleaned), None


def _money(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, str, Decimal)):
        return None, "Enter an amount."
    try:
        amount = Decimal(str(value).strip())
    except InvalidOperation:
        return None, "Enter an amount."
    if not amount.is_finite() or amount <= 0 or amount > MAX_SALARY_AMOUNT:
        return None, "Enter an amount greater than zero."
    if amount != amount.quantize(Decimal("0.01")):
        return None, "Use at most 2 decimal places."
    return amount.quantize(Decimal("0.01")), None


def _probation(value):
    if isinstance(value, str) and value.strip().isdecimal():
        value = int(value.strip())
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 12:
        return None, "Enter a whole number of months from 0 to 12."
    return value, None


def _salary_type(value):
    cleaned = value.strip().lower() if isinstance(value, str) else None
    if cleaned not in SALARY_TYPES:
        return None, "Choose hourly or fixed."
    return cleaned, None


def _country(value):
    cleaned = value.strip().upper() if isinstance(value, str) else None
    if not cleaned or not _COUNTRY.fullmatch(cleaned):
        return None, "Use a 2-letter country code."
    return cleaned, None


def _optional_line(value):
    if value is None or (isinstance(value, str) and not value.strip()):
        return None, None
    return _text(value, 200)


def normalize_profile_fields(data, *, today=None):
    """Validate the supplied profile fields and return ``(values, errors)``.

    Only keys present in ``data`` are checked, so edits can be partial.
    """
    today = today or date.today()
    checks = {
        "given_name": _name, "family_name": _name,
        "date_of_birth": lambda v: _date_of_birth(v, today),
        "passport_number": _passport,
        "address_line1": lambda v: _text(v, 200), "address_line2": _optional_line,
        "city": lambda v: _text(v, 100), "postcode": _postcode, "country": _country,
        "start_date": lambda v: _start_date(v, today),
        "salary_type": _salary_type, "salary_amount": _money, "probation_months": _probation,
    }
    values, errors = {}, {}
    for field, check in checks.items():
        if field == "country" and (data.get(field) is None or (isinstance(data[field], str) and not data[field].strip())):
            continue  # an empty country means omitted (defaults to GB on registration)
        if field in data:
            values[field], error = check(data[field])
            if error:
                errors[field] = error
    return values, errors


def _require_all(data, errors, fields):
    for field in fields:
        value = data.get(field)
        if value is None or (isinstance(value, str) and not value.strip()):
            errors[field] = "This field is required."


def _staff_role_id(value):
    if isinstance(value, bool) or value in (None, ""):
        return None, "Choose a job role."
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None, "Must be a valid role identifier."
    return (number, None) if number > 0 else (None, "Must be a valid role identifier.")


def _version(data, errors):
    raw = data.get(VERSION_FIELD)
    message = "Send the version from the last review."
    if not isinstance(raw, str) or not raw.strip():
        errors[VERSION_FIELD] = message
        return None
    try:
        parsed = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError:
        parsed = None
    if parsed is None or parsed.tzinfo is None:
        errors[VERSION_FIELD] = message
        return None
    return parsed


def validate_staff_creation(data, *, today=None):
    """Create account and profile: every mandatory field, email and password."""
    data = data or {}
    values, errors = normalize_profile_fields(data, today=today)
    _require_all(data, errors, REQUIRED_PROFILE_FIELDS)
    raw_email = data.get("email")
    email = raw_email.strip().lower() if isinstance(raw_email, str) else ""
    if len(email) > MAX_EMAIL_LENGTH or not EMAIL_RE.fullmatch(email):
        errors["email"] = "Enter a valid email address."
    values["staff_role_id"], role_error = _staff_role_id(data.get("staff_role_id"))
    if role_error:
        errors["staff_role_id"] = role_error
    try:
        password = validate_password(data)
    except StaffValidationError as error:
        errors.update(error.fields)
        password = None
    if errors:
        raise StaffValidationError(errors)
    values.update({"email": email, "password": password})
    values.setdefault("country", "GB")
    return values


def validate_registration_draft(data, *, today=None):
    """#81 P5: the chat registration draft (no password): every mandatory field, email and job role."""
    data = data or {}
    values, errors = normalize_profile_fields(data, today=today)
    _require_all(data, errors, REQUIRED_PROFILE_FIELDS)
    raw_email = data.get("email")
    email = raw_email.strip().lower() if isinstance(raw_email, str) else ""
    if len(email) > MAX_EMAIL_LENGTH or not EMAIL_RE.fullmatch(email):
        errors["email"] = "Enter a valid email address."
    values["staff_role_id"], role_error = _staff_role_id(data.get("staff_role_id"))
    if role_error:
        errors["staff_role_id"] = role_error
    if errors:
        raise StaffValidationError(errors)
    values["email"] = email
    values.setdefault("country", "GB")
    return values


def validate_edit_draft(data, *, today=None):
    """#81 P5: the chat edit draft; any subset of the profile fields and the job role (may be empty)."""
    data = data or {}
    values, errors = normalize_profile_fields(data, today=today)
    if "staff_role_id" in data:
        values["staff_role_id"], role_error = _staff_role_id(data["staff_role_id"])
        if role_error:
            errors["staff_role_id"] = role_error
    if errors:
        raise StaffValidationError(errors)
    return values


def validate_profile_completion(data, *, today=None):
    """Complete the profile of an existing account: all mandatory fields."""
    data = data or {}
    values, errors = normalize_profile_fields(data, today=today)
    _require_all(data, errors, REQUIRED_PROFILE_FIELDS)
    values["staff_role_id"], role_error = _staff_role_id(data.get("staff_role_id"))
    if role_error:
        errors["staff_role_id"] = role_error
    version = _version(data, errors)
    if errors:
        raise StaffValidationError(errors)
    values.setdefault("country", "GB")
    return values, version


def validate_profile_edit(data, *, today=None):
    """Edit any subset of the profile fields and the job role."""
    data = data or {}
    values, errors = normalize_profile_fields(data, today=today)
    if "staff_role_id" in data:
        values["staff_role_id"], role_error = _staff_role_id(data["staff_role_id"])
        if role_error:
            errors["staff_role_id"] = role_error
    for required in REQUIRED_PROFILE_FIELDS:
        if required in data and data[required] is None:
            errors[required] = "This field is required."
    version = _version(data, errors)
    if not values and not errors:
        errors["body"] = "No editable fields were supplied."
    if errors:
        raise StaffValidationError(errors)
    return values, version


def age_on(birth, on):
    return on.year - birth.year - ((on.month, on.day) < (birth.month, birth.day))


def check_profile_consistency(profile, role):
    """Cross-field rules on the complete, merged profile and the job role.

    ``role`` needs ``branch``. Rules (plan section 2.2): Management uses fixed
    salary, age at the start date is at least 16, a GB postcode has UK shape
    and the amount is plausible for its salary type.
    """
    errors = {}
    if role.get("branch") == MANAGEMENT_BRANCH and profile.get("salary_type") != SALARY_FIXED:
        errors["salary_type"] = "Management roles are paid a fixed salary."
    birth, start = profile.get("date_of_birth"), profile.get("start_date")
    if birth and start and age_on(birth, start) < MIN_AGE_AT_START:
        errors["start_date"] = f"Staff must be at least {MIN_AGE_AT_START} at their start date."
    end = profile.get("employment_end_date")
    if start and end and start > end:
        errors["start_date"] = "The start date cannot be after the employment end date."
    postcode = profile.get("postcode")
    if (profile.get("country") or "GB") == "GB" and postcode and not _UK_POSTCODE.fullmatch(postcode):
        errors["postcode"] = "Enter a valid UK postcode."
    amount, kind = profile.get("salary_amount"), profile.get("salary_type")
    if amount is not None and kind == SALARY_HOURLY and amount > MAX_HOURLY_AMOUNT:
        errors["salary_amount"] = "An hourly rate must be 500.00 or less."
    if amount is not None and kind == SALARY_FIXED and amount > MAX_ANNUAL_AMOUNT:
        errors["salary_amount"] = "An annual salary must be 1,000,000.00 or less."
    if errors:
        raise StaffValidationError(errors)
