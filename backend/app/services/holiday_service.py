"""#88 P2: employee holiday requests, Management decisions and the yearly allowance.

Rules (PM decisions, 2 and 4 December 2026):
* Days are counted Tuesday to Sunday (``WORKING_DAYS``); Monday is the restaurant
  closing day and is never deducted. A half day at either end counts 0.5 and must
  fall on a counted day (a half day on a Monday is refused). A request with no
  counted day (only Mondays) is refused. Bank holidays are not deducted.
* The allowance is per calendar year of the holiday. A request that spans two
  years is refused. Earned days are 25/12 for each full month employed (a month
  counts when the person is employed on its 1st) up to the holiday's last day,
  capped at 25, rounded down to 0.5. The allowance is cumulative by date: for every pending
  or approved request R in the year (plus the candidate), the days of all requests ending on
  or before R's last day must not exceed the days earned by R's last day, whatever the order
  in which they were booked or approved.
* The check runs on create and again on approve, under a per-user advisory
  transaction lock so concurrent requests cannot together exceed it.
* The user id always comes from the session; other people's rows are 404.
* No self-approval: Management cannot approve or reject their own request (403), the
  Management list leaves out the actor's own requests and the requester is not
  notified of their own request.
"""
from datetime import date, datetime, timedelta
from decimal import Decimal
from fractions import Fraction
from math import floor
from zoneinfo import ZoneInfo

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.db.dbcon import SessionLocal
from app.services import notification_service as notifications
from app.services import staff_audit_events as events
from app.services.permission_service import DECIDE_HOLIDAY_REQUESTS, REQUEST_HOLIDAY
from app.services.staff_profile_service import _audit_event, _authorize
from app.services.staff_validation_service import StaffValidationError

WORKING_DAYS = (1, 2, 3, 4, 5, 6)  # Tuesday to Sunday (date.weekday()); Monday is closed
ANNUAL_ALLOWANCE = 25
NOTE_MAX = 500
STATUSES = ("pending", "approved", "rejected", "cancelled")
LIST_LIMIT = 200
_LOCK_NAMESPACE = 88 << 40  # one advisory-lock key per user id inside this namespace
OVERLAP_CONSTRAINT = "holiday_requests_no_overlap_88"

_COLUMNS = "id,user_id,start_date,end_date,start_half_day,end_half_day,days,note,status,decision_reason,decided_by,decided_at,created_at"


class HolidayError(Exception):
    code = "HOLIDAY_ERROR"
    status = 400


class HolidayNotFound(HolidayError):
    code, status = "HOLIDAY_NOT_FOUND", 404


class HolidayOverlap(HolidayError):
    code, status = "HOLIDAY_OVERLAP", 409


class HolidayAllowanceExceeded(HolidayError):
    code, status = "HOLIDAY_ALLOWANCE_EXCEEDED", 409


class HolidayOwnRequest(HolidayError):
    code, status = "HOLIDAY_OWN_REQUEST", 403


class HolidayNotPending(HolidayError):
    code, status = "HOLIDAY_NOT_PENDING", 409


LONDON = ZoneInfo("Europe/London")


def _today():
    """Today's date at the restaurant (Europe/London), not the server's clock or zone."""
    return datetime.now(LONDON).date()


# ---- pure rules --------------------------------------------------------------------------------

def parse_iso_date(value, field, errors):
    if not isinstance(value, str) or len(value) != 10:
        errors[field] = "Use a date in the form YYYY-MM-DD."
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        errors[field] = "Use a date in the form YYYY-MM-DD."
        return None


def working_days_between(start, end):
    """Counted days (Tuesday to Sunday) in the inclusive range."""
    return sum(1 for offset in range((end - start).days + 1) if (start + timedelta(days=offset)).weekday() in WORKING_DAYS)


def count_days(start, end, start_half, end_half):
    """Days charged to the allowance, or a field-error dict via StaffValidationError."""
    errors = {}
    if start == end and start_half and end_half:
        errors["end_half_day"] = "A single day cannot be two half days. Choose one half day or none."
    for flag, day, field in ((start_half, start, "start_half_day"), (end_half, end, "end_half_day")):
        if flag and day.weekday() not in WORKING_DAYS:
            errors[field] = "A half day cannot fall on a Monday (the restaurant is closed). Choose a Tuesday to Sunday."
    if errors:
        raise StaffValidationError(errors)
    total = Fraction(working_days_between(start, end)) - Fraction(1, 2) * (int(start_half) + int(end_half))
    if total <= 0:
        raise StaffValidationError({"end_date": "The request has no counted days: Mondays (restaurant closed) are not deducted. Choose at least one Tuesday to Sunday."})
    return total


def earned_days(employed_from, year, as_of):
    """25/12 per month whose 1st falls in ``year``, on/before ``as_of`` and on/after the start date; max 25."""
    if employed_from is None:
        return Fraction(0)
    months = 0
    for month in range(1, 13):
        first = date(year, month, 1)
        if employed_from <= first <= as_of:
            months += 1
    return min(Fraction(ANNUAL_ALLOWANCE), Fraction(months * ANNUAL_ALLOWANCE, 12))


def available_days(earned, used):
    """Earned minus used, rounded down to a half day and never below zero."""
    return max(Fraction(0), Fraction(floor((earned - used) * 2), 2))


def _num(value):
    return float(value)


def validate_new_request(body, today):
    if not isinstance(body, dict):
        raise StaffValidationError({"start_date": "Send the request as a JSON object."})
    errors = {}
    start = parse_iso_date(body.get("start_date"), "start_date", errors)
    end = parse_iso_date(body.get("end_date"), "end_date", errors)
    halves = {}
    for field in ("start_half_day", "end_half_day"):
        value = body.get(field, False)
        if not isinstance(value, bool):
            errors[field] = "Use true or false."
        halves[field] = value is True
    note = body.get("note")
    if note is not None and not isinstance(note, str):
        errors["note"] = "The note must be text."
    elif isinstance(note, str):
        note = note.strip() or None
        if note and len(note) > NOTE_MAX:
            errors["note"] = f"The note must be at most {NOTE_MAX} characters."
    if not errors:
        if end < start:
            errors["end_date"] = "The end date must not be before the start date."
        if start < today:
            errors["start_date"] = "The start date must not be in the past."
        if start.year != end.year and "end_date" not in errors:
            errors["end_date"] = "A holiday cannot span two calendar years. Make one request for each year."
    if errors:
        raise StaffValidationError(errors)
    days = count_days(start, end, halves["start_half_day"], halves["end_half_day"])
    return {"start": start, "end": end, "start_half": halves["start_half_day"], "end_half": halves["end_half_day"],
            "note": note, "days": days}


def validate_reason(reason):
    if not isinstance(reason, str) or not reason.strip():
        raise StaffValidationError({"reason": "Give a reason for rejecting the request."})
    reason = reason.strip()
    if len(reason) > NOTE_MAX:
        raise StaffValidationError({"reason": f"The reason must be at most {NOTE_MAX} characters."})
    return reason


# ---- database helpers --------------------------------------------------------------------------

def _lock_user(db, user_id):
    """Serialise allowance checks and writes for one user until the transaction ends."""
    db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": _LOCK_NAMESPACE + int(user_id)})


def _year_requests(db, user_id, year, exclude_id=0):
    """The user's pending and approved requests starting in ``year``, oldest end date first."""
    rows = db.execute(text("""SELECT id,status,end_date,days FROM public.holiday_requests
        WHERE user_id=:id AND status IN ('pending','approved') AND start_date>=:first AND start_date<=:last AND id<>:exclude
        ORDER BY end_date,id"""), {"id": user_id, "first": date(year, 1, 1), "last": date(year, 12, 31), "exclude": exclude_id}).mappings().all()
    return [{"id": r["id"], "status": r["status"], "end": r["end_date"], "days": Fraction(str(r["days"] or 0))} for r in rows]


def _used_days(db, user_id, year, exclude_id=0):
    used = {"pending": Fraction(0), "approved": Fraction(0)}
    for row in _year_requests(db, user_id, year, exclude_id):
        used[row["status"]] += row["days"]
    return used


def _employed_from(db, user_id):
    row = db.execute(text("SELECT start_date FROM public.staff_profiles WHERE user_id=:id"), {"id": user_id}).mappings().first()
    return row["start_date"] if row else None


def _allowance(db, user_id, year, as_of, exclude_id=0):
    """Whole-year figures: earned by ``as_of``, days used (all pending and approved) and what remains."""
    earned = earned_days(_employed_from(db, user_id), year, as_of)
    used = _used_days(db, user_id, year, exclude_id)
    return earned, used, available_days(earned, used["pending"] + used["approved"])


def _check_allowance(db, user_id, start, end, days, exclude_id=0):
    """Refuse a request if, once added, any request's end date is overdrawn.

    Cumulative by date: for each request R among the user's pending/approved requests in the
    year plus the candidate, days of requests ending on or before R's end date must not exceed
    the days earned by that end date (rounded down to 0.5, cap 25). Booking order is irrelevant.
    """
    employed = _employed_from(db, user_id)
    others = _year_requests(db, user_id, start.year, exclude_id)
    candidate = {"id": None, "status": "candidate", "end": end, "days": Fraction(days)}
    everything = others + [candidate]
    for target in sorted(everything, key=lambda r: (r["end"], r["id"] is None)):
        earned = earned_days(employed, start.year, target["end"])
        before = [r for r in everything if r["end"] <= target["end"]]
        total = sum((r["days"] for r in before), Fraction(0))
        if total <= available_days(earned, 0):
            continue
        if target is candidate:
            prior = [r for r in before if r is not candidate]
            approved = sum((r["days"] for r in prior if r["status"] == "approved"), Fraction(0))
            pending = sum((r["days"] for r in prior if r["status"] == "pending"), Fraction(0))
            available = available_days(earned, approved + pending)
            raise HolidayAllowanceExceeded(
                f"Only {_num(available):g} holiday days are available for {start.year} up to {end.isoformat()} "
                f"({_num(earned):.2f} earned, {_num(approved):g} approved, {_num(pending):g} pending); "
                f"this request needs {_num(days):g}.")
        raise HolidayAllowanceExceeded(
            f"This request would overdraw an earlier holiday: only {_num(available_days(earned, 0)):g} days are earned "
            f"by {target['end'].isoformat()} in {start.year} but {_num(total):g} would be booked up to then.")


def _public(row, with_person=False):
    out = {"id": row["id"], "start_date": row["start_date"].isoformat(), "end_date": row["end_date"].isoformat(),
           "start_half_day": bool(row["start_half_day"]), "end_half_day": bool(row["end_half_day"]),
           "days": _num(row["days"]), "note": row["note"], "status": row["status"],
           "decision_reason": row["decision_reason"],
           "decided_at": row["decided_at"].isoformat() if row["decided_at"] else None,
           "created_at": row["created_at"].isoformat() if row["created_at"] else None}
    if with_person:
        out.update(user_id=row["user_id"], full_name=row.get("full_name"), job_role=row.get("role_name"),
                   decided_by=row["decided_by"])
    return out


def _span(row):
    start, end = row["start_date"], row["end_date"]
    label = start.isoformat() if start == end else f"{start.isoformat()} to {end.isoformat()}"
    return f"{label} ({_num(row['days']):g} {'day' if _num(row['days']) == 1 else 'days'})"


def _overlap_or_raise(error):
    original = getattr(error, "orig", None)
    if getattr(original, "pgcode", None) == "23P01" or OVERLAP_CONSTRAINT in str(error):
        return HolidayOverlap("These dates overlap another pending or approved holiday request.")
    return error


def _audit(db, actor_id, user_id, action, row):
    _audit_event(db, actor_id, user_id, action, request_id=row["id"], start_date=row["start_date"].isoformat(),
                 end_date=row["end_date"].isoformat(), days=_num(row["days"]))


def _name(db, user_id):
    row = db.execute(text("SELECT full_name FROM public.users WHERE id=:id"), {"id": user_id}).mappings().first()
    return row["full_name"] if row else "A colleague"


def _own_row(db, request_id, user_id):
    row = db.execute(text(f"SELECT {_COLUMNS} FROM public.holiday_requests WHERE id=:id AND user_id=:user_id FOR UPDATE"),
                     {"id": request_id, "user_id": user_id}).mappings().first()
    if not row:
        raise HolidayNotFound("Holiday request not found.")
    return dict(row)


# ---- requester operations (user id is always the session user) ----------------------------------

def create_request(actor_id, body):
    values = validate_new_request(body, _today())
    with SessionLocal() as db:
        try:
            _authorize(db, actor_id, REQUEST_HOLIDAY)
            _lock_user(db, actor_id)
            _check_allowance(db, actor_id, values["start"], values["end"], values["days"])
            try:
                row = dict(db.execute(text(f"""INSERT INTO public.holiday_requests
                    (user_id,start_date,end_date,start_half_day,end_half_day,days,note)
                    VALUES (:user_id,:start,:end,:start_half,:end_half,:days,:note) RETURNING {_COLUMNS}"""),
                                      {"user_id": actor_id, "start": values["start"], "end": values["end"],
                                       "start_half": values["start_half"], "end_half": values["end_half"],
                                       "days": Decimal(str(float(values["days"]))), "note": values["note"]}).mappings().first())
            except IntegrityError as error:
                raise _overlap_or_raise(error) from None
            _audit(db, actor_id, actor_id, events.HOLIDAY_REQUESTED, row)
            notifications.create_holiday_requested_notifications(
                db, row["id"], actor_id, f"{_name(db, actor_id)} requested holiday {_span(row)}. Open Holiday Requests to decide.")
            db.commit()
            return _public(row)
        except Exception:
            db.rollback()
            raise


def cancel_request(actor_id, request_id):
    """Cancel the session user's own pending request; anything else is 404 or 409."""
    with SessionLocal() as db:
        try:
            _authorize(db, actor_id, REQUEST_HOLIDAY)
            _lock_user(db, actor_id)
            row = _own_row(db, request_id, actor_id)
            if row["status"] != "pending":
                raise HolidayNotPending("Only a pending request can be cancelled.")
            row = dict(db.execute(text(f"""UPDATE public.holiday_requests SET status='cancelled'
                WHERE id=:id AND user_id=:user_id AND status='pending' RETURNING {_COLUMNS}"""),
                                  {"id": request_id, "user_id": actor_id}).mappings().first())
            _audit(db, actor_id, actor_id, events.HOLIDAY_CANCELLED, row)
            db.commit()
            return _public(row)
        except Exception:
            db.rollback()
            raise


def allowance_summary(db, user_id, year, today):
    """Figures for ``year``: earned so far (to today for the current year, else to 31 December),
    approved and pending days in the year, and remaining = earned - approved - pending (min 0)."""
    as_of = today if year == today.year else date(year, 12, 31)
    earned, used, available = _allowance(db, user_id, year, as_of)
    return {"year": year, "annual_allowance": ANNUAL_ALLOWANCE, "earned": round(_num(earned), 2),
            "approved": _num(used["approved"]), "pending": _num(used["pending"]), "remaining": _num(available)}


def list_own_requests(actor_id, year=None):
    today = _today()
    year = _parse_year(year, today)
    with SessionLocal() as db:
        _authorize(db, actor_id, REQUEST_HOLIDAY)
        rows = db.execute(text(f"""SELECT {_COLUMNS} FROM public.holiday_requests WHERE user_id=:id
            ORDER BY start_date DESC,id DESC LIMIT :limit"""), {"id": actor_id, "limit": LIST_LIMIT}).mappings().all()
        return {"requests": [_public(dict(row)) for row in rows], "allowance": allowance_summary(db, actor_id, year, today)}


def _parse_year(value, today):
    if value is None or value == "":
        return today.year
    if not isinstance(value, str) or not value.isdecimal() or not 2000 <= int(value) <= 2100:
        raise StaffValidationError({"year": "Use a four-digit year."})
    return int(value)


# ---- Management operations -----------------------------------------------------------------------

def list_requests(actor_id, status=None, date_from=None, date_to=None):
    errors = {}
    if status not in (None, "") and status not in STATUSES:
        errors["status"] = "Use pending, approved, rejected or cancelled."
    first = parse_iso_date(date_from, "from", errors) if date_from else None
    last = parse_iso_date(date_to, "to", errors) if date_to else None
    if first and last and last < first:
        errors["to"] = "The end date must not be before the start date."
    if errors:
        raise StaffValidationError(errors)
    clauses, params = ["h.user_id<>:actor"], {"limit": LIST_LIMIT, "actor": actor_id}  # own requests are decided by others
    if status:
        clauses.append("h.status=:status")
        params["status"] = status
    if last:
        clauses.append("h.start_date<=:last")
        params["last"] = last
    if first:
        clauses.append("h.end_date>=:first")
        params["first"] = first
    where = "WHERE " + " AND ".join(clauses) if clauses else ""
    with SessionLocal() as db:
        _authorize(db, actor_id, DECIDE_HOLIDAY_REQUESTS)
        rows = db.execute(text(f"""SELECT h.id,h.user_id,h.start_date,h.end_date,h.start_half_day,h.end_half_day,h.days,h.note,
            h.status,h.decision_reason,h.decided_by,h.decided_at,h.created_at,u.full_name,sr.role_name
            FROM public.holiday_requests h JOIN public.users u ON u.id=h.user_id
            LEFT JOIN public.staff_roles sr ON sr.id=u.staff_role_id {where}
            ORDER BY (h.status='pending') DESC,h.start_date,h.id LIMIT :limit"""), params).mappings().all()
        return {"requests": [_public(dict(row), with_person=True) for row in rows]}


def approve_request(actor_id, request_id):
    return _decide(actor_id, request_id, True, None)


def reject_request(actor_id, request_id, reason):
    return _decide(actor_id, request_id, False, validate_reason(reason))


def _decide(actor_id, request_id, approve, reason):
    with SessionLocal() as db:
        try:
            _authorize(db, actor_id, DECIDE_HOLIDAY_REQUESTS)
            owner = db.execute(text("SELECT user_id FROM public.holiday_requests WHERE id=:id"), {"id": request_id}).mappings().first()
            if not owner:
                raise HolidayNotFound("Holiday request not found.")
            _lock_user(db, owner["user_id"])
            row = db.execute(text(f"SELECT {_COLUMNS} FROM public.holiday_requests WHERE id=:id FOR UPDATE"),
                             {"id": request_id}).mappings().first()
            if not row:
                raise HolidayNotFound("Holiday request not found.")
            row = dict(row)
            if row["user_id"] == actor_id:  # no self-approval, checked under the row lock
                raise HolidayOwnRequest("You cannot approve or reject your own holiday request. Ask another Management user.")
            if row["status"] != "pending":
                raise HolidayNotPending(f"This request is already {row['status']} and cannot be decided.")
            if approve:  # the allowance may have changed since the request was made
                _check_allowance(db, row["user_id"], row["start_date"], row["end_date"], Fraction(str(row["days"])), exclude_id=row["id"])
            row = dict(db.execute(text(f"""UPDATE public.holiday_requests SET status=:status,decision_reason=:reason,
                decided_by=:actor,decided_at=now() WHERE id=:id AND status='pending' RETURNING {_COLUMNS}"""),
                                  {"status": "approved" if approve else "rejected", "reason": reason, "actor": actor_id,
                                   "id": request_id}).mappings().first())
            _audit(db, actor_id, row["user_id"], events.HOLIDAY_APPROVED if approve else events.HOLIDAY_REJECTED, row)
            outcome = "approved" if approve else f"rejected. Reason: {reason}"
            notifications.create_holiday_decided_notification(
                db, row["user_id"], row["id"], approve, f"Your holiday request {_span(row)} was {outcome}")
            db.commit()
            return _public(row)
        except Exception:
            db.rollback()
            raise


# ---- shift flag ---------------------------------------------------------------------------------

def approved_holiday_ranges(db, first, last, user_id=None):
    """{user_id: [(start, end)]} of approved holidays touching the period; shifts are never modified."""
    params = {"first": first, "last": last}
    sql = ("SELECT user_id,start_date,end_date FROM public.holiday_requests "
           "WHERE status='approved' AND start_date<=:last AND end_date>=:first")
    if user_id is not None:
        sql += " AND user_id=:id"
        params["id"] = user_id
    ranges = {}
    for row in db.execute(text(sql), params).mappings().all():
        ranges.setdefault(row["user_id"], []).append((row["start_date"], row["end_date"]))
    return ranges


def on_holiday(ranges, day):
    return any(start <= day <= end for start, end in ranges)
