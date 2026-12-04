from flask import Blueprint
from app.controllers.holiday_controller import list_controller,approve_controller,reject_controller
from app.middleware.authorization_middleware import require_permission
from app.services.permission_service import DECIDE_HOLIDAY_REQUESTS
# #88: Management-only decisions. The own-request routes live in me_route.
holiday_bp=Blueprint("holiday_requests",__name__)
@holiday_bp.get("")
@require_permission(DECIDE_HOLIDAY_REQUESTS)
def holiday_list():return list_controller()
@holiday_bp.post("/<int:request_id>/approve")
@require_permission(DECIDE_HOLIDAY_REQUESTS)
def holiday_approve(request_id):return approve_controller(request_id)
@holiday_bp.post("/<int:request_id>/reject")
@require_permission(DECIDE_HOLIDAY_REQUESTS)
def holiday_reject(request_id):return reject_controller(request_id)
