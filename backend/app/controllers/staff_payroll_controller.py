"""#84 P2 controllers: own documents and payslips (session user only) and the Management equivalents."""
from flask import Response, g, request

from app.controllers.staff_controller import _respond
from app.services import staff_payroll_service as payroll
from app.services.staff_document_service import issue_own_document_url, list_own_documents


def _actor():
    return g.current_user["id"]  # /me routes take the user id from the session only


def _pdf(content, month):
    response = Response(content, mimetype="application/pdf")
    response.headers["Content-Disposition"] = f'attachment; filename="payslip-{month}.pdf"'
    response.headers["Cache-Control"] = "no-store"
    return response


def _respond_pdf(function, month):
    """Reuse the shared error mapping; only a successful render becomes a PDF attachment."""
    holder = {}
    outcome = _respond(lambda: holder.update(pdf=function()) or {})
    return outcome if isinstance(outcome, tuple) else _pdf(holder["pdf"], month)


def own_documents_controller():
    return _respond(lambda: list_own_documents(_actor()))


def own_document_url_controller(document_id):
    return _respond(lambda: issue_own_document_url(document_id, _actor()))


def own_payslips_controller():
    return _respond(lambda: payroll.list_own_payslips(_actor()))


def staff_payslips_controller(user_id):
    return _respond(lambda: payroll.list_staff_payslips(user_id, _actor()))


def own_payslip_pdf_controller(month):
    return _respond_pdf(lambda: payroll.own_payslip_pdf(_actor(), month), month)


def staff_payslip_pdf_controller(user_id, month):
    return _respond_pdf(lambda: payroll.staff_payslip_pdf(user_id, _actor(), month), month)


def shifts_controller():
    return _respond(lambda: payroll.staff_shifts_overview(request.args.get("from"), request.args.get("to"), _actor()))
