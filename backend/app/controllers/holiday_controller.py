"""#88 P2 controllers: holiday requests. The requester id is always the session user."""
from flask import g, jsonify, request

from app.controllers.staff_controller import _respond
from app.services import holiday_service as holidays


def _actor():
    return g.current_user["id"]


def _run(function, success=200):
    """Map holiday errors to their own codes; everything else uses the shared staff mapping."""
    caught = {}

    def guarded():
        try:
            return function()
        except holidays.HolidayError as error:
            caught["error"] = error
            return {}
    outcome = _respond(guarded, success)
    if "error" not in caught:
        return outcome
    error = caught["error"]
    response = jsonify({"error": {"code": error.code, "message": str(error)}})
    response.status_code = error.status
    response.headers["Cache-Control"] = "no-store"
    return response


def create_controller():
    return _run(lambda: holidays.create_request(_actor(), request.get_json(silent=True)), 201)


def own_list_controller():
    return _run(lambda: holidays.list_own_requests(_actor(), request.args.get("year")))


def cancel_controller(request_id):
    return _run(lambda: holidays.cancel_request(_actor(), request_id))


def list_controller():
    return _run(lambda: holidays.list_requests(_actor(), request.args.get("status"), request.args.get("from"), request.args.get("to")))


def approve_controller(request_id):
    return _run(lambda: holidays.approve_request(_actor(), request_id))


def reject_controller(request_id):
    body = request.get_json(silent=True)
    return _run(lambda: holidays.reject_request(_actor(), request_id, body.get("reason") if isinstance(body, dict) else None))
