import logging
from flask import g,jsonify,request
from app.services.permission_service import normalize_role,normalize_status
from app.services.staff_validation_service import validate_status,StaffValidationError
from app.services.staff_service import list_staff,list_operational_roles,change_staff_status,create_password_reset,StaffNotFound,StaffConflict,DuplicateStaff,StaleStaff
from app.services.staff_profile_service import create_staff_with_profile,update_staff_profile,get_staff_detail,StaffForbidden
from app.services.staff_profile_validation import validate_staff_creation,validate_profile_edit,PROFILE_FIELDS,VERSION_FIELD
from app.services.staff_document_service import DocumentNotFound,DocumentConflict
from app.services.document_storage_service import DocumentStorageError
from app.utils.file_validation import FileValidationError
from app.utils.request_validation import RequestValidationError,reject_unknown_fields,require_json_object
logger=logging.getLogger(__name__)
# #81: access follows the job role, so application_role is no longer accepted; full_name is derived.
REGISTRATION_FIELDS=PROFILE_FIELDS+("email","password","password_confirmation","staff_role_id")
UPDATE_FIELDS=PROFILE_FIELDS+("staff_role_id",VERSION_FIELD)
STORAGE_STATUS={"DOCUMENT_NOT_FOUND":404,"STORAGE_NOT_CONFIGURED":503}
STATUS_FIELDS=("status",)
def _json_body(allowed):
    try:return reject_unknown_fields(require_json_object(request.get_json(silent=True)),allowed)
    except RequestValidationError as error:raise StaffValidationError(error.fields or {"body":error.message}) from error
def _respond(function,success=200):
    try:
        result=function();response=jsonify(result);response.status_code=success;response.headers["Cache-Control"]="no-store";return response
    except StaffValidationError as error:return jsonify({"error":{"code":"INVALID_STAFF_FIELDS","message":"Check the highlighted fields.","fields":error.fields}}),400
    except StaffForbidden:return jsonify({"error":{"code":"FORBIDDEN","message":"You do not have permission to perform this action."}}),403
    except StaleStaff as error:return jsonify({"error":{"code":"STALE_STAFF_EDIT","message":str(error)}}),409
    except DocumentConflict as error:return jsonify({"error":{"code":"DOCUMENT_CONFLICT","message":str(error)}}),409
    except DocumentNotFound:return jsonify({"error":{"code":"DOCUMENT_NOT_FOUND","message":"Document not found."}}),404
    except FileValidationError as error:return jsonify({"error":{"code":error.code,"message":error.message}}),(413 if error.code=="FILE_TOO_LARGE" else 400)
    except DocumentStorageError as error:return jsonify({"error":{"code":error.code,"message":error.message}}),STORAGE_STATUS.get(error.code,502)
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
def detail_controller(user_id):return _respond(lambda:{"staff":get_staff_detail(user_id,g.current_user["id"])})
def register_controller():return _respond(lambda:create_staff_with_profile(validate_staff_creation(_json_body(REGISTRATION_FIELDS)),g.current_user["id"]),201)
def update_controller(user_id):
    def action():
        values,version=validate_profile_edit(_json_body(UPDATE_FIELDS))
        return update_staff_profile(user_id,values,version,g.current_user["id"])
    return _respond(action)
def status_controller(user_id):return _respond(lambda:{"staff":change_staff_status(user_id,validate_status(_json_body(STATUS_FIELDS)),g.current_user["id"])})
def reset_controller(user_id):return _respond(lambda:create_password_reset(user_id,g.current_user["id"]))
