"""Masking helpers for #81 staff personal data (P2).

Lists, chat reviews, snapshots, receipts and logs use these helpers so that
passport numbers, dates of birth, addresses and pay are never shown in full
unless a Management user takes an explicit, audited reveal action. Masks
have a fixed shape so they do not reveal the length of the hidden value.
"""

MASK = "****"
REDACTED = "[hidden]"

# Profile fields (staff_profiles, P1) that identify a person or reveal pay.
# Names, job role, start date, salary type and probation stay visible to
# Management; the chat review masks only the passport (plan section 2.6).
SENSITIVE_PROFILE_FIELDS = frozenset({
    "passport_number", "date_of_birth", "address_line1", "address_line2",
    "city", "postcode", "salary_amount",
})
# Values that must never appear in any output or log, even masked.
NEVER_EXPOSED_FIELDS = frozenset({
    "password", "password_hash", "token", "signed_url", "storage_key",
    "service_key", "authorization",
})


def mask_passport(value):
    """Show only the last 3 characters: ``****123``."""
    text = "".join(str(value or "").split()).upper()
    if len(text) < 5:
        return MASK
    return MASK + text[-3:]


def mask_date_of_birth(_value):
    """Dates of birth are fully hidden outside an audited reveal."""
    return "**/**/****"


def mask_postcode(value):
    """Keep only the UK outward code (``SW1A ***``); otherwise hide it all."""
    parts = str(value or "").strip().upper().split()
    if len(parts) == 2 and 2 <= len(parts[0]) <= 4 and parts[0].isalnum():
        return parts[0] + " ***"
    return MASK


def mask_text(_value):
    """Generic mask for addresses and pay values."""
    return REDACTED


_FIELD_MASKERS = {
    "passport_number": mask_passport,
    "date_of_birth": mask_date_of_birth,
    "postcode": mask_postcode,
}


def _field_key(key):
    """Compare field names case-insensitively, treating ``-`` as ``_``."""
    return str(key).strip().lower().replace("-", "_")


def mask_profile(values):
    """Return a copy of a profile mapping with every sensitive value masked.

    ``None`` stays ``None`` so callers can still show "missing" states.
    Never-exposed keys are dropped entirely. Keys are matched without regard
    to case, so ``Authorization`` or ``Passport_Number`` are handled too.
    """
    masked = {}
    for key, value in dict(values or {}).items():
        field = _field_key(key)
        if field in NEVER_EXPOSED_FIELDS:
            continue
        if field in SENSITIVE_PROFILE_FIELDS and value is not None:
            masked[key] = _FIELD_MASKERS.get(field, mask_text)(value)
        else:
            masked[key] = value
    return masked


def changed_field_names(before, after):
    """Names (never values) of fields whose value differs, for audit metadata."""
    before = dict(before or {})
    after = dict(after or {})
    return sorted(key for key in set(before) | set(after)
                  if before.get(key) != after.get(key) and _field_key(key) not in NEVER_EXPOSED_FIELDS)
