"""#84 P2 controllers: own documents and payslips (session user only) and the Management equivalents."""
from flask import Response, g, request

from app.controllers.staff_controller import _respond
from app.services import staff_payroll_service as payroll
from app.services.staff_document_service import issue_own_document_url, list_own_documents
from app.services.staff_validation_service import StaffValidationError


def _actor():
    return g.current_user["id"]  # /me routes take the user id from the session only


def _pdf(content, month, inline=False):
    response = Response(content, mimetype="application/pdf")
    disposition = "inline" if inline else "attachment"
    response.headers["Content-Disposition"] = f'{disposition}; filename="payslip-{month}.pdf"'
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


def parse_inline_flag():
    """#87: ``?inline=1`` asks for an in-browser view; absent, 0 or false keeps the download."""
    value = request.args.get("inline")
    if value is None or value in ("0", "false"):
        return False
    if value in ("1", "true"):
        return True
    raise StaffValidationError({"inline": "Use inline=1 to view in the browser."})


def parse_view_mode():
    """#87: ``mode`` from the JSON body or query; ``download`` (default) or ``view``. Returns True for view."""
    body = request.get_json(silent=True)
    mode = body.get("mode") if isinstance(body, dict) else None
    mode = request.args.get("mode") if mode is None else mode
    if mode is None or mode == "download":
        return False
    if mode == "view":
        return True
    raise StaffValidationError({"mode": "Choose view or download."})


def parse_source():
    """#85: ``?source=chat`` tags the audit row of a Management payslip view; absent means no tag."""
    value = request.args.get("source")
    if value is None:
        return None
    if value == "chat":
        return value
    raise StaffValidationError({"source": "Use source=chat or omit it."})


def own_documents_controller():
    return _respond(lambda: list_own_documents(_actor()))


def own_document_url_controller(document_id):
    return _respond(lambda: issue_own_document_url(document_id, _actor(), inline=parse_view_mode()))


def own_payslips_controller():
    return _respond(lambda: payroll.list_own_payslips(_actor()))


def staff_payslips_controller(user_id):
    return _respond(lambda: payroll.list_staff_payslips(user_id, _actor()))


def own_payslip_pdf_controller(month):
    return _inline_pdf(lambda inline: payroll.own_payslip_pdf(_actor(), month), month)


def staff_payslip_pdf_controller(user_id, month):
    return _inline_pdf(lambda inline: payroll.staff_payslip_pdf(user_id, _actor(), month, inline, parse_source()), month)


def _inline_pdf(render, month):
    chosen = {}

    def action():
        chosen["inline"] = parse_inline_flag()  # a bad value is a 400 through the shared mapping
        return render(chosen["inline"])
    holder = {}
    outcome = _respond(lambda: holder.update(pdf=action()) or {})
    return outcome if isinstance(outcome, tuple) else _pdf(holder["pdf"], month, chosen["inline"])


def shifts_controller():
    return _respond(lambda: payroll.staff_shifts_overview(request.args.get("from"), request.args.get("to"), _actor()))


def own_shifts_controller():
    # Only from/to are read; a user id in the request is ignored by design.
    return _respond(lambda: payroll.own_shifts(request.args.get("from"), request.args.get("to"), _actor()))
