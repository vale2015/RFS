"""#81 retention fields (PM approved, plan section 2.4; not legal advice).

Deactivating an account sets ``employment_end_date`` and ``retention_until``.
A scheduled purge job is out of #81 scope, so nothing is deleted here.
"""
from datetime import date

from sqlalchemy import text

# Years kept after employment ends. The profile follows the longest rule.
DOCUMENT_RETENTION_YEARS = {
    "passport": 2, "right_to_work": 2, "employment_contract": 6, "tax_number": 6, "cv": 1,
}
PROFILE_RETENTION_YEARS = max(DOCUMENT_RETENTION_YEARS.values())
LIVE_DOCUMENT_STATES = ("stored", "superseded")


def add_years(day, years):
    try:
        return day.replace(year=day.year + years)
    except ValueError:  # 29 February
        return day.replace(year=day.year + years, day=28)


def set_retention_on_deactivation(db, user_id, today=None):
    """Stamp the profile and live documents; returns the employment end date."""
    today = today or date.today()
    start = db.execute(text("SELECT start_date FROM public.staff_profiles WHERE user_id=:id FOR UPDATE"),
                       {"id": user_id}).scalar()
    end = max(today, start) if start else today  # CHECK: end date is not before start
    if start:
        db.execute(text("""UPDATE public.staff_profiles SET employment_end_date=:end,retention_until=:keep,
            updated_at=now() WHERE user_id=:id"""),
                   {"end": end, "keep": add_years(end, PROFILE_RETENTION_YEARS), "id": user_id})
    for doc_type, years in DOCUMENT_RETENTION_YEARS.items():
        db.execute(text("""UPDATE public.staff_documents SET retention_until=:keep
            WHERE user_id=:id AND doc_type=:doc_type AND state IN ('stored','superseded')"""),
                   {"keep": add_years(end, years), "id": user_id, "doc_type": doc_type})
    return end


def clear_retention_on_reactivation(db, user_id):
    """An account that returns to work is no longer counting down to deletion."""
    db.execute(text("""UPDATE public.staff_profiles SET employment_end_date=NULL,retention_until=NULL,
        updated_at=now() WHERE user_id=:id"""), {"id": user_id})
    db.execute(text("""UPDATE public.staff_documents SET retention_until=NULL
        WHERE user_id=:id AND state IN ('stored','superseded')"""), {"id": user_id})
