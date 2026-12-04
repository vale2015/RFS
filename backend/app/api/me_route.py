from flask import Blueprint
from app.controllers.staff_payroll_controller import own_documents_controller,own_document_url_controller,own_payslips_controller,own_payslip_pdf_controller,own_shifts_controller
from app.controllers.holiday_controller import create_controller as holiday_create_controller,own_list_controller as holiday_own_list_controller,cancel_controller as holiday_cancel_controller
from app.middleware.authorization_middleware import require_permission
from app.services.permission_service import VIEW_OWN_DOCUMENTS,VIEW_OWN_PAYSLIPS,VIEW_OWN_SHIFTS,REQUEST_HOLIDAY
# #84: own-data routes. No blueprint-level permission (every role may call them);
# each view checks its own permission and the controllers use the session user id only.
me_bp=Blueprint("me",__name__)
@me_bp.get("/documents")
@require_permission(VIEW_OWN_DOCUMENTS)
def my_documents():return own_documents_controller()
@me_bp.post("/documents/<uuid:document_id>/signed-url")
@require_permission(VIEW_OWN_DOCUMENTS)
def my_document_url(document_id):return own_document_url_controller(document_id)
@me_bp.get("/payslips")
@require_permission(VIEW_OWN_PAYSLIPS)
def my_payslips():return own_payslips_controller()
@me_bp.get("/payslips/<month>.pdf")
@require_permission(VIEW_OWN_PAYSLIPS)
def my_payslip_pdf(month):return own_payslip_pdf_controller(month)
@me_bp.get("/shifts")
@require_permission(VIEW_OWN_SHIFTS)
def my_shifts():return own_shifts_controller()
@me_bp.post("/holiday-requests")
@require_permission(REQUEST_HOLIDAY)
def my_holiday_create():return holiday_create_controller()
@me_bp.get("/holiday-requests")
@require_permission(REQUEST_HOLIDAY)
def my_holiday_list():return holiday_own_list_controller()
@me_bp.post("/holiday-requests/<int:request_id>/cancel")
@require_permission(REQUEST_HOLIDAY)
def my_holiday_cancel(request_id):return holiday_cancel_controller(request_id)
