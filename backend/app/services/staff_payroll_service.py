"""#84 P2: demonstration payslips and the Management shift overview.

Payslips are never stored. Each is computed on request from the assigned
shifts in ``staff_shifts`` and the pay set on the staff profile, and shown as
gross pay only (no PAYE, National Insurance or pension) in a PDF marked as a
demonstration. Hourly roles: shift hours x hourly rate. Fixed-salary roles:
annual salary / 12. Every figure is a Decimal rounded ROUND_HALF_UP to pence.
"""
import re
from datetime import date, datetime, time
from decimal import ROUND_HALF_UP, Decimal
from io import BytesIO

from sqlalchemy import text

from app.db.dbcon import SessionLocal
from app.services import staff_audit_events as events
from app.services.holiday_service import approved_holiday_ranges, on_holiday
from app.services.permission_service import VIEW_OWN_PAYSLIPS, VIEW_OWN_SHIFTS, VIEW_STAFF_PAYSLIPS, VIEW_STAFF_SHIFTS
from app.services.staff_profile_service import _audit_event, _authorize
from app.services.staff_service import StaffConflict, StaffNotFound
from app.services.staff_validation_service import StaffValidationError

PENCE = Decimal("0.01")
HOURS_PER_YEAR = Decimal("2080")  # PM decision 4: hourly equivalent = salary / 2,080
MONTHS_LISTED = 24
MAX_OVERVIEW_DAYS = 93
DEMO_NOTICE = "Demonstration payslip, not a legal document"
_MONTH = re.compile(r"(20\d{2})-(0[1-9]|1[0-2])")


class PayNotRecorded(StaffConflict):
    """The staff profile has no usable pay rate, so a payslip cannot be produced."""


def money(value):
    return Decimal(value).quantize(PENCE, rounding=ROUND_HALF_UP)


def hours_between(start, end):
    """Hours between two same-day times as whole minutes / 60, ROUND_HALF_UP to 2 dp.

    Whole minutes avoid a seconds-level exact half (18 s = 0.005 h) that Python's
    default rounding would resolve differently from the database CHECK. A shift
    must end after it starts; ``24:00`` is not a valid time and is never written
    (end the shift at 23:59 or split it across two days).
    """
    if not isinstance(start, time) or not isinstance(end, time) or end <= start:
        raise ValueError("A shift must end after it starts on the same day.")
    minutes = (end.hour * 60 + end.minute) - (start.hour * 60 + start.minute)
    return (Decimal(minutes) / Decimal(60)).quantize(PENCE, rounding=ROUND_HALF_UP)


def parse_month(value):
    """Return (YYYY-MM, first day, first day of next month) or raise a field error."""
    match = _MONTH.fullmatch(value) if isinstance(value, str) else None
    if not match:
        raise StaffValidationError({"month": "Use a month in the form YYYY-MM."})
    year, month = int(match.group(1)), int(match.group(2))
    first = date(year, month, 1)
    following = date(year + (month == 12), month % 12 + 1, 1)
    return value, first, following


def _pay(profile):
    """Normalise the profile pay to ('hourly'|'fixed', Decimal) or None when unusable."""
    if not profile or profile.get("salary_type") not in ("hourly", "fixed") or profile.get("salary_amount") is None:
        return None
    amount = Decimal(profile["salary_amount"])
    return (profile["salary_type"], amount) if amount > 0 else None


def hourly_rate_for(pay):
    kind, amount = pay
    return money(amount) if kind == "hourly" else money(amount / HOURS_PER_YEAR)


def gross_pay(pay, hours):
    """Gross for one month: hours x rate (hourly) or annual / 12 (fixed)."""
    kind, amount = pay
    return money(Decimal(hours) * amount) if kind == "hourly" else money(amount / 12)


def _fmt(value):
    return format(value, "f")


def _profile_pay(db, user_id):
    row = db.execute(text("SELECT salary_type,salary_amount FROM public.staff_profiles WHERE user_id=:id"),
                     {"id": user_id}).mappings().first()
    return _pay(dict(row) if row else None)


def _require_user(db, user_id):
    row = db.execute(text("""SELECT u.full_name,sr.role_name FROM public.users u
        LEFT JOIN public.staff_roles sr ON sr.id=u.staff_role_id WHERE u.id=:id"""), {"id": user_id}).mappings().first()
    if not row:
        raise StaffNotFound("Staff account not found.")
    return dict(row)


def _list_months(permission, user_id, actor_id):
    with SessionLocal() as db:
        _authorize(db, actor_id, permission)
        _require_user(db, user_id)
        pay = _profile_pay(db, user_id)
        rows = db.execute(text("""SELECT to_char(shift_date,'YYYY-MM') AS month,sum(hours) AS hours,count(*) AS shifts
            FROM public.staff_shifts WHERE user_id=:id GROUP BY 1 ORDER BY 1 DESC LIMIT :limit"""),
                          {"id": user_id, "limit": MONTHS_LISTED}).mappings().all()
        payslips = [{"month": row["month"], "shifts": int(row["shifts"]), "hours": _fmt(Decimal(row["hours"])),
                     "gross_pay": _fmt(gross_pay(pay, row["hours"])) if pay else None} for row in rows]
        return {"payslips": payslips, "currency": "GBP", "notice": DEMO_NOTICE}


def list_own_payslips(actor_id):
    return _list_months(VIEW_OWN_PAYSLIPS, actor_id, actor_id)


def list_staff_payslips(user_id, actor_id):
    return _list_months(VIEW_STAFF_PAYSLIPS, user_id, actor_id)


def _payslip_data(permission, user_id, actor_id, month, audit, inline=False, source=None):
    month, first, following = parse_month(month)
    with SessionLocal() as db:
        try:
            _authorize(db, actor_id, permission)
            person = _require_user(db, user_id)
            pay = _profile_pay(db, user_id)
            row = db.execute(text("""SELECT sum(hours) AS hours,count(*) AS shifts FROM public.staff_shifts
                WHERE user_id=:id AND shift_date>=:first AND shift_date<:following"""),
                             {"id": user_id, "first": first, "following": following}).mappings().first()
            if not row or not row["shifts"]:
                raise StaffNotFound("No payslip for this month.")
            if not pay:
                raise PayNotRecorded("A pay rate has not been recorded for this person.")
            if audit:
                _audit_event(db, actor_id, user_id, events.STAFF_PAYSLIP_VIEWED, month=month,
                             mode="view" if inline else None, source=source)
            db.commit()
            hours = Decimal(row["hours"])
            return {"month": month, "name": person["full_name"], "job_role": person["role_name"],
                    "pay_type": pay[0], "hours": hours, "hourly_rate": hourly_rate_for(pay),
                    "annual_salary": money(pay[1]) if pay[0] == "fixed" else None, "gross": gross_pay(pay, hours)}
        except Exception:
            db.rollback()
            raise


def own_payslip_pdf(actor_id, month):
    return render_payslip_pdf(_payslip_data(VIEW_OWN_PAYSLIPS, actor_id, actor_id, month, False))


def staff_payslip_pdf(user_id, actor_id, month, inline=False, source=None):
    """Management download (or in-browser view, #87) of another person's payslip; audited (month, mode and source only)."""
    return render_payslip_pdf(_payslip_data(VIEW_STAFF_PAYSLIPS, user_id, actor_id, month, True, inline, source))


def render_payslip_pdf(data):
    """A one-page PDF titled Payslip with a diagonal demonstration watermark."""
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    buffer = BytesIO()
    pdf = canvas.Canvas(buffer, pagesize=A4, pageCompression=0, invariant=1)
    pdf.setTitle("Payslip")
    pdf.setAuthor("Demonstration")
    width, height = A4
    pdf.saveState()
    pdf.setFillGray(0.88)
    pdf.setFont("Helvetica-Bold", 30)
    pdf.translate(width / 2, height / 2)
    pdf.rotate(45)
    pdf.drawCentredString(0, 0, DEMO_NOTICE)
    pdf.restoreState()
    pdf.setFillGray(0)
    pdf.setFont("Helvetica-Bold", 22)
    pdf.drawString(60, height - 80, "Payslip")
    pdf.setFont("Helvetica", 12)
    lines = [f"Pay month: {data['month']}", f"Name: {data['name']}", f"Job role: {data['job_role'] or 'Not set'}",
             f"Hours worked from assigned shifts: {_fmt(data['hours'])}"]
    if data["pay_type"] == "hourly":
        lines.append(f"Hourly rate: GBP {_fmt(data['hourly_rate'])}")
    else:
        lines.append(f"Annual salary: GBP {_fmt(data['annual_salary'])} (paid 1/12 per month)")
    lines += [f"Gross pay: GBP {_fmt(data['gross'])}", "No tax, National Insurance or pension deductions are shown."]
    y = height - 130
    for line in lines:
        pdf.drawString(60, y, line)
        y -= 22
    pdf.setFont("Helvetica-Oblique", 10)
    pdf.drawString(60, 60, DEMO_NOTICE + ".")
    pdf.showPage()
    pdf.save()
    return buffer.getvalue()


def _check_period(date_from, date_to):
    errors = {}
    parsed = {}
    for name, value in (("from", date_from), ("to", date_to)):
        try:
            if not isinstance(value, str) or len(value) != 10:
                raise ValueError
            parsed[name] = date.fromisoformat(value)
        except ValueError:
            errors[name] = "Use a date in the form YYYY-MM-DD."
    if not errors and parsed["to"] < parsed["from"]:
        errors["to"] = "The end date must not be before the start date."
    elif not errors and (parsed["to"] - parsed["from"]).days + 1 > MAX_OVERVIEW_DAYS:
        errors["to"] = f"Choose a period of at most {MAX_OVERVIEW_DAYS} days."
    if errors:
        raise StaffValidationError(errors)
    return parsed["from"], parsed["to"]


def _hhmm(value):
    return value.strftime("%H:%M") if isinstance(value, (time, datetime)) else str(value)[:5]


def staff_shifts_overview(date_from, date_to, actor_id):
    """Every staff member with job role, pay and their shifts in a bounded period.

    Identity fields (email, phone, address, NI, date of birth, passport) are never selected.
    """
    first, last = _check_period(date_from, date_to)
    with SessionLocal() as db:
        _authorize(db, actor_id, VIEW_STAFF_SHIFTS)
        people = db.execute(text("""SELECT u.id,u.full_name,sr.role_name,sr.branch,p.salary_type,p.salary_amount
            FROM public.users u LEFT JOIN public.staff_roles sr ON sr.id=u.staff_role_id
            LEFT JOIN public.staff_profiles p ON p.user_id=u.id
            WHERE u.status='active' OR EXISTS (SELECT 1 FROM public.staff_shifts s WHERE s.user_id=u.id
                AND s.shift_date>=:first AND s.shift_date<=:last)
            ORDER BY sr.branch,sr.role_name,u.full_name,u.id"""), {"first": first, "last": last}).mappings().all()
        shifts = db.execute(text("""SELECT user_id,shift_date,start_time,end_time,hours FROM public.staff_shifts
            WHERE shift_date>=:first AND shift_date<=:last ORDER BY user_id,shift_date,start_time"""),
                            {"first": first, "last": last}).mappings().all()
        holidays = approved_holiday_ranges(db, first, last)  # #88: flag only; shift rows are unchanged
        by_user = {}
        for row in shifts:
            by_user.setdefault(row["user_id"], []).append(
                {"date": row["shift_date"].isoformat(), "start": _hhmm(row["start_time"]),
                 "end": _hhmm(row["end_time"]), "hours": _fmt(Decimal(row["hours"])),
                 "holiday_approved": on_holiday(holidays.get(row["user_id"], ()), row["shift_date"])})
        staff = []
        for person in people:
            pay = _pay(dict(person))
            mine = by_user.get(person["id"], [])
            entry = {"id": person["id"], "name": person["full_name"], "job_role": person["role_name"],
                     "branch": person["branch"], "pay_type": pay[0] if pay else None,
                     "hourly_wage": None, "annual_salary": None, "hourly_equivalent": None,
                     "shifts": mine, "total_hours": _fmt(sum((Decimal(s["hours"]) for s in mine), Decimal("0.00")))}
            if pay and pay[0] == "hourly":
                entry["hourly_wage"] = _fmt(money(pay[1]))
            elif pay:
                entry["annual_salary"] = _fmt(money(pay[1]))
                entry["hourly_equivalent"] = _fmt(hourly_rate_for(pay))
            staff.append(entry)
        return {"from": first.isoformat(), "to": last.isoformat(), "staff": staff, "currency": "GBP"}


def own_shifts(date_from, date_to, actor_id):
    """#85: the session user's own shifts and total hours in a bounded period.

    The user id is always ``actor_id`` (the session), never a request value.
    """
    first, last = _check_period(date_from, date_to)
    with SessionLocal() as db:
        _authorize(db, actor_id, VIEW_OWN_SHIFTS)
        person = _require_user(db, actor_id)
        rows = db.execute(text("""SELECT shift_date,start_time,end_time,hours FROM public.staff_shifts
            WHERE user_id=:id AND shift_date>=:first AND shift_date<=:last ORDER BY shift_date,start_time"""),
                          {"id": actor_id, "first": first, "last": last}).mappings().all()
        holidays = approved_holiday_ranges(db, first, last, actor_id).get(actor_id, ())  # #88: flag only
        shifts = [{"date": row["shift_date"].isoformat(), "start": _hhmm(row["start_time"]), "end": _hhmm(row["end_time"]),
                   "hours": _fmt(Decimal(row["hours"])), "job_role": person["role_name"],
                   "holiday_approved": on_holiday(holidays, row["shift_date"])} for row in rows]
        total = sum((Decimal(s["hours"]) for s in shifts), Decimal("0.00"))
        return {"from": first.isoformat(), "to": last.isoformat(), "shifts": shifts, "total_hours": _fmt(total)}
