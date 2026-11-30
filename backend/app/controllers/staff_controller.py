import logging
from flask import g,jsonify,request
from app.services.permission_service import normalize_role,normalize_status
from app.services.staff_validation_service import validate_registration,validate_update,validate_status,StaffValidationError
from app.services.staff_service import list_staff,get_staff_by_id,list_operational_roles,register_staff,update_staff,change_staff_status,create_password_reset,StaffNotFound,StaffConflict,DuplicateStaff
from app.utils.request_validation import RequestValidationError,reject_unknown_fields,require_json_object
logger=logging.getLogger(__name__)
REGISTRATION_FIELDS=("full_name","email","password","password_confirmation","application_role","staff_role_id")
UPDATE_FIELDS=("full_name","application_role","staff_role_id")
STATUS_FIELDS=("status",)
def _json_body(allowed):
    try:return reject_unknown_fields(require_json_object(request.get_json(silent=True)),allowed)
    except RequestValidationError as error:raise StaffValidationError(error.fields or {"body":error.message}) from error
def _respond(function,success=200):
    try:
        result=function();response=jsonify(result);response.status_code=success;response.headers["Cache-Control"]="no-store";return response
    except StaffValidationError as error:return jsonify({"error":{"code":"INVALID_STAFF_FIELDS","message":"Check the highlighted fields.","fields":error.fields}}),400
    except DuplicateStaff as error:return jsonify({"error":{"code":"DUPLICATE_EMAIL","message":str(error)}}),409
    except StaffConflict as error:return jsonify({"error":{"code":"STAFF_CONFLICT","message":str(error)}}),409
    except StaffNotFound:return jsonify({"error":{"code":"STAFF_NOT_FOUND","message":"Staff account not found."}}),404
    except ValueError as error:return jsonify({"error":{"code":"INVALID_FILTER","message":str(error)}}),400
    except Exception:logger.exception("Staff account request failed.");return jsonify({"error":{"code":"STAFF_REQUEST_FAILED","message":"The staff request could not be completed."}}),500
def list_controller():
    def action():
        status=request.args.get("status");role=request.args.get("role")
        if status:status=normalize_status(status)
        if role:role=normalize_role(role)
        role_id=request.args.get("staff_role_id",type=int)
        return {"staff":list_staff(request.args.get("search"),status,role,role_id)}
    return _respond(action)
def roles_controller():return _respond(lambda:{"roles":list_operational_roles()})
def detail_controller(user_id):return _respond(lambda:{"staff":get_staff_by_id(user_id)})
def register_controller():return _respond(lambda:register_staff(validate_registration(_json_body(REGISTRATION_FIELDS)),g.current_user["id"]),201)
def update_controller(user_id):return _respond(lambda:{"staff":update_staff(user_id,validate_update(_json_body(UPDATE_FIELDS)),g.current_user["id"])})
def status_controller(user_id):return _respond(lambda:{"staff":change_staff_status(user_id,validate_status(_json_body(STATUS_FIELDS)),g.current_user["id"])})
def reset_controller(user_id):return _respond(lambda:create_password_reset(user_id,g.current_user["id"]))
