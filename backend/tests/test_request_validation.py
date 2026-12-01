"""#8: shared request limits and validation (synthetic data, no database)."""
import math

import pytest

import app.controllers.auth_controller as auth_controller
import app.controllers.booking_controller as booking_controller
import app.controllers.demand_controller as demand_controller
import app.controllers.forecast_accuracy_controller as accuracy_controller
import app.controllers.report_history_controller as history_controller
import app.controllers.staff_controller as staff_controller
import app.services.events_service as events_service
from app import create_app
from app.utils import request_validation as rv

SENTINEL = "SENTINEL-raw-exception-8"
AUTH = {"Authorization": "Bearer manager"}


def unreachable(*args, **kwargs):
    raise AssertionError("service must not be reached for invalid input")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(
        "app.middleware.auth_middleware.decode_user_token",
        lambda token: {"user": {"id": 7, "role": "manager"}},
    )
    return create_app().test_client()


# ---- helper unit tests -------------------------------------------------

def test_require_json_object_rejects_non_objects():
    for body in (None, [], "text", 3, {}):
        with pytest.raises(rv.RequestValidationError):
            rv.require_json_object(body)
    assert rv.require_json_object({"a": 1}) == {"a": 1}


def test_reject_unknown_fields_does_not_echo_names():
    with pytest.raises(rv.RequestValidationError) as error:
        rv.reject_unknown_fields({"a": 1, "evil<script>": 2}, ("a",))
    assert "evil" not in error.value.message
    assert "evil" not in str(error.value.fields)
    assert rv.reject_unknown_fields({"a": 1}, ("a", "b")) == {"a": 1}


@pytest.mark.parametrize("value", [5, ["x"], "x" * 11])
def test_validate_string_rejects_bad_values(value):
    with pytest.raises(rv.RequestValidationError):
        rv.validate_string(value, "field", 10)


def test_validate_string_rules():
    assert rv.validate_string(None, "field", 10) is None
    assert rv.validate_string("  ok ", "field", 10) == "ok"
    with pytest.raises(rv.RequestValidationError):
        rv.validate_string(None, "field", 10, required=True)
    with pytest.raises(rv.RequestValidationError):
        rv.validate_string("a", "field", 10, min_length=2)


@pytest.mark.parametrize("value", [True, 0, 11, 1.5, "1.5", "abc", None, [1], float("nan")])
def test_validate_integer_rejects_bad_values(value):
    with pytest.raises(rv.RequestValidationError):
        rv.validate_integer(value, "n", 1, 10, allow_numeric_string=True)


def test_validate_integer_accepts_valid_values():
    assert rv.validate_integer(5, "n", 1, 10) == 5
    assert rv.validate_integer(5.0, "n", 1, 10) == 5
    assert rv.validate_integer("5", "n", 1, 10, allow_numeric_string=True) == 5
    with pytest.raises(rv.RequestValidationError):
        rv.validate_integer("5", "n", 1, 10)


@pytest.mark.parametrize("value", [True, "3", None, -0.1, 10.1, math.inf, math.nan])
def test_validate_number_rejects_bad_values(value):
    with pytest.raises(rv.RequestValidationError):
        rv.validate_number(value, "n", 0, 10)


def test_validate_number_accepts_floats():
    assert rv.validate_number(2.5, "n", 0, 10) == 2.5


@pytest.mark.parametrize("value", [None, 20260101, "2026-1-5", "20260105", "2026-02-30",
                                   "2026-01-05T00:00", "1999-12-31", "2101-01-01", "x" * 5000])
def test_parse_iso_date_rejects_bad_values(value):
    with pytest.raises(rv.RequestValidationError):
        rv.parse_iso_date(value, "d")


def test_parse_iso_date_and_range_limit():
    start = rv.parse_iso_date("2026-01-01", "d")
    end = rv.parse_iso_date("2026-01-31", "d")
    assert rv.validate_date_range(start, end, 31) == (start, end)
    with pytest.raises(rv.RequestValidationError):
        rv.validate_date_range(start, rv.parse_iso_date("2026-02-01", "d"), 31)
    with pytest.raises(rv.RequestValidationError):
        rv.validate_date_range(end, start, 31)


def test_query_integer_rejects_malformed():
    assert rv.query_integer({"n": "7"}, "n", minimum=1, maximum=10) == 7
    assert rv.query_integer({}, "n", default=3, minimum=1, maximum=10) == 3
    for raw in ("abc", "7.5", "99", "9" * 40):
        with pytest.raises(rv.RequestValidationError):
            rv.query_integer({"n": raw}, "n", minimum=1, maximum=10)


# ---- global body limit -------------------------------------------------

def test_body_limit_is_above_report_snapshot_limit():
    from app.services.report_history_service import MAX_FILE_BYTES, MAX_SNAPSHOT_BYTES
    assert rv.MAX_REQUEST_BODY_BYTES > MAX_SNAPSHOT_BYTES
    assert rv.MAX_REQUEST_BODY_BYTES > MAX_FILE_BYTES
    assert create_app().config["MAX_CONTENT_LENGTH"] == rv.MAX_REQUEST_BODY_BYTES


@pytest.mark.parametrize("method,path", [
    ("post", "/api/booking/add"),
    ("post", "/api/demand/"),
    ("patch", "/api/auth/profile"),
    ("post", "/api/staff/registrations"),
    ("post", "/api/staff-cost/actuals"),
    ("post", "/api/reports/history"),
])
def test_oversized_body_returns_safe_json_413(client, monkeypatch, method, path):
    big = '{"notes": "' + "x" * (rv.MAX_REQUEST_BODY_BYTES + 10) + '"}'
    response = getattr(client, method)(path, data=big, headers={**AUTH, "Content-Type": "application/json"})
    assert response.status_code == 413
    assert response.get_json() == {"error": {"code": "REQUEST_TOO_LARGE",
                                             "message": "The request body is too large."}}


def test_oversized_body_without_content_length_is_rejected(client):
    import io
    big = b'{"notes": "' + b"x" * (rv.MAX_REQUEST_BODY_BYTES + 10) + b'"}'
    response = client.post("/api/booking/add", input_stream=io.BytesIO(big),
                           headers={**AUTH, "Content-Type": "application/json"})
    assert response.status_code == 413
    assert response.get_json()["error"]["code"] == "REQUEST_TOO_LARGE"


def test_body_just_under_limit_is_not_rejected_as_too_large(client, monkeypatch):
    monkeypatch.setattr(booking_controller, "create_booking_and_sync_features", unreachable)
    body = '{"notes": "' + "x" * 600 + '"}'
    response = client.post("/api/booking/add", data=body,
                           headers={**AUTH, "Content-Type": "application/json"})
    assert response.status_code == 400  # fails field rules, not the size limit


# ---- booking -----------------------------------------------------------

VALID_BOOKING = {"booking_date": "2026-11-03", "booking_time": "19:00", "party_size": 4,
                 "booking_type": "advance", "customer_name": "Sam", "notes": "Window"}


def test_booking_valid_payload_still_created(client, monkeypatch):
    monkeypatch.setattr(booking_controller, "create_booking_and_sync_features",
                        lambda data: {"id": 1, **data})
    response = client.post("/api/booking/add", json=VALID_BOOKING, headers=AUTH)
    assert response.status_code == 201
    response = client.post("/api/booking/add", json={**VALID_BOOKING, "party_size": "6"}, headers=AUTH)
    assert response.status_code == 201 and response.get_json()["booking"]["party_size"] == 6


@pytest.mark.parametrize("change", [
    {"party_size": 0}, {"party_size": -1}, {"party_size": 1001}, {"party_size": 2.5},
    {"party_size": True}, {"party_size": "abc"}, {"party_size": [4]},
    {"booking_date": "2026-11-02"},  # Monday
    {"booking_date": "11/03/2026"}, {"booking_date": 5}, {"booking_date": "2026-1-5"},
    {"booking_type": "vip"}, {"booking_type": ["advance"]},
    {"booking_time": "x" * 11}, {"booking_time": 1900},
    {"customer_name": "n" * 101}, {"customer_name": 5},
    {"notes": "n" * 501}, {"notes": {"a": 1}},
    {"unexpected": "field"}, {"id": 1},
])
def test_booking_create_rejects_malformed_input(client, monkeypatch, change):
    monkeypatch.setattr(booking_controller, "create_booking_and_sync_features", unreachable)
    response = client.post("/api/booking/add", json={**VALID_BOOKING, **change}, headers=AUTH)
    assert response.status_code == 400
    assert isinstance(response.get_json()["error"], str)


@pytest.mark.parametrize("body", [[], "text", None, {}])
def test_booking_create_rejects_non_object_bodies(client, monkeypatch, body):
    monkeypatch.setattr(booking_controller, "create_booking_and_sync_features", unreachable)
    response = client.post("/api/booking/add", json=body, headers=AUTH)
    assert response.status_code == 400


def test_booking_create_rejects_invalid_json_text(client):
    response = client.post("/api/booking/add", data="{not json", headers={**AUTH, "Content-Type": "application/json"})
    assert response.status_code == 400


@pytest.mark.parametrize("change", [
    {"party_size": 0}, {"party_size": "x"}, {"booking_type": "vip"}, {"customer_name": "n" * 101},
    {"notes": "n" * 501}, {"booking_date": "garbage"}, {"unexpected": 1},
])
def test_booking_update_rejects_malformed_input(client, monkeypatch, change):
    monkeypatch.setattr(booking_controller, "fetch_booking_by_id_service",
                        lambda booking_id: {"booking_date": "2026-11-03"})
    monkeypatch.setattr(booking_controller, "update_booking_and_sync_features", unreachable)
    response = client.put("/api/booking/1", json=change, headers=AUTH)
    assert response.status_code == 400


def test_booking_update_valid_and_monday_rule(client, monkeypatch):
    monkeypatch.setattr(booking_controller, "fetch_booking_by_id_service",
                        lambda booking_id: {"booking_date": "2026-11-03"})
    monkeypatch.setattr(booking_controller, "update_booking_and_sync_features",
                        lambda booking_id, data: {"id": booking_id, **data})
    assert client.put("/api/booking/1", json={"party_size": 5}, headers=AUTH).status_code == 200
    assert client.put("/api/booking/1", json={"booking_date": "2026-11-02"}, headers=AUTH).status_code == 400


def test_booking_failure_does_not_leak_exception_text(client, monkeypatch):
    def boom(data):
        raise RuntimeError(SENTINEL)
    monkeypatch.setattr(booking_controller, "create_booking_and_sync_features", boom)
    response = client.post("/api/booking/add", json=VALID_BOOKING, headers=AUTH)
    assert response.status_code == 500 and SENTINEL not in response.get_data(as_text=True)


# ---- demand ------------------------------------------------------------

VALID_DEMAND = {"date": "2026-01-05", "same_day_covers": 10, "walk_in_covers": 5,
                "advance_covers": 20, "avg_duration_min": 75.5}


def test_demand_insert_valid_payload(client, monkeypatch):
    monkeypatch.setattr(demand_controller, "insert_demand_record", lambda data: {"message": "ok"})
    assert client.post("/api/demand/", json=VALID_DEMAND, headers=AUTH).status_code == 201


@pytest.mark.parametrize("change", [
    {"date": "05/01/2026"}, {"date": 20260105}, {"date": "1999-01-01"},
    {"same_day_covers": -1}, {"walk_in_covers": 100001}, {"advance_covers": "20"},
    {"advance_covers": 1.5}, {"same_day_covers": True},
    {"avg_duration_min": -5}, {"avg_duration_min": 1441}, {"avg_duration_min": "75"},
    {"avg_duration_min": float("inf")}, {"extra": 1},
])
def test_demand_insert_rejects_malformed_input(client, monkeypatch, change):
    monkeypatch.setattr(demand_controller, "insert_demand_record", unreachable)
    response = client.post("/api/demand/", json={**VALID_DEMAND, **change}, headers=AUTH)
    assert response.status_code == 400


def test_demand_insert_rejects_missing_field_and_non_object(client, monkeypatch):
    monkeypatch.setattr(demand_controller, "insert_demand_record", unreachable)
    partial = {k: v for k, v in VALID_DEMAND.items() if k != "date"}
    assert client.post("/api/demand/", json=partial, headers=AUTH).status_code == 400
    assert client.post("/api/demand/", json=[VALID_DEMAND], headers=AUTH).status_code == 400


@pytest.mark.parametrize("query", [
    "days_ahead=abc", "days_ahead=8", "days_ahead=7.5", "days_ahead=" + "9" * 40, "days=abc",
    "days_ahead=7&selected_date=2026-13-01", "days_ahead=7&selected_date=garbage",
    "days_ahead=7&date=1999-01-01", "days_ahead=7&selected_date=" + "2" * 5000,
])
def test_demand_forecast_rejects_malformed_query(client, monkeypatch, query):
    monkeypatch.setattr(demand_controller, "prediction_demand", unreachable)
    response = client.get(f"/api/demand/forecast?{query}", headers=AUTH)
    assert response.status_code == 400


def test_demand_forecast_valid_query_unchanged(client, monkeypatch):
    seen = {}
    monkeypatch.setattr(demand_controller, "prediction_demand",
                        lambda **kwargs: seen.update(kwargs) or {"ok": True})
    assert client.get("/api/demand/forecast?days_ahead=10&selected_date=2026-11-03", headers=AUTH).status_code == 200
    assert seen == {"days_ahead": 10, "selected_date": "2026-11-03"}
    assert client.get("/api/demand/forecast", headers=AUTH).status_code == 200
    assert seen["days_ahead"] == 7
    assert client.get("/api/demand/forecast?days=10&date=2026-11-03", headers=AUTH).status_code == 200


# ---- staff cost / accuracy --------------------------------------------

@pytest.mark.parametrize("query", [
    "days_ahead=8", "days_ahead=abc", "selected_date=2026-02-30", "selected_date=20261103",
    "selected_date=1999-01-01", "selected_date=" + "9" * 3000,
])
def test_staff_cost_forecast_rejects_malformed_query(client, monkeypatch, query):
    import app.controllers.staff_cost_controller as staff_cost_controller
    monkeypatch.setattr(staff_cost_controller, "generate_staff_cost_forecast", unreachable)
    response = client.post(f"/api/staff-cost/forecast?{query}", headers=AUTH)
    assert response.status_code == 400


@pytest.mark.parametrize("query", ["days=7", "days=abc", "days=" + "9" * 50, "dataset=other"])
def test_accuracy_report_rejects_malformed_query(client, monkeypatch, query):
    monkeypatch.setattr(accuracy_controller, "get_accuracy_report", unreachable)
    response = client.get(f"/api/staff-cost/accuracy?{query}", headers=AUTH)
    assert response.status_code == 400


def test_accuracy_report_valid_query(client, monkeypatch):
    monkeypatch.setattr(accuracy_controller, "get_accuracy_report", lambda days, dataset: {"d": days, "s": dataset})
    assert client.get("/api/staff-cost/accuracy?days=30&dataset=demo", headers=AUTH).get_json() == {"d": 30, "s": "demo"}


@pytest.mark.parametrize("body", [
    {"service_date": "2026-01-05"}, {"actual_covers": 3},
    {"service_date": "2026-01-05", "actual_covers": 3, "extra": 1}, [], "x", None, {},
])
def test_actual_create_rejects_bad_bodies(client, monkeypatch, body):
    monkeypatch.setattr(accuracy_controller, "record_actual", unreachable)
    response = client.post("/api/staff-cost/actuals", json=body, headers=AUTH)
    assert response.status_code == 400 and isinstance(response.get_json()["error"], str)


@pytest.mark.parametrize("body", [
    {"actual_covers": 3}, {"reason": "because"},
    {"actual_covers": 3, "reason": "because", "extra": 1}, [], None,
])
def test_actual_correct_rejects_bad_bodies(client, monkeypatch, body):
    monkeypatch.setattr(accuracy_controller, "correct_actual", unreachable)
    response = client.patch("/api/staff-cost/actuals/2026-01-05", json=body, headers=AUTH)
    assert response.status_code == 400


def test_actual_create_valid_body_reaches_service(client, monkeypatch):
    monkeypatch.setattr(accuracy_controller, "record_actual", lambda d, c, u: {"service_date": d, "actual_covers": c})
    response = client.post("/api/staff-cost/actuals", json={"service_date": "2026-01-05", "actual_covers": 3}, headers=AUTH)
    assert response.status_code == 201


# ---- events ------------------------------------------------------------

@pytest.mark.parametrize("start,end", [
    ("2026-11-01", "2026-12-15"),      # over 31 days
    ("2026-11-10", "2026-11-01"),      # reversed
    ("2026-13-01", "2026-13-02"), ("20261101", "20261102"), ("garbage", "2026-11-02"),
    ("1999-01-01", "1999-01-02"), ("2026-11-01", None), (None, "2026-11-02"),
    ("2" * 3000, "2026-11-02"),
])
def test_events_range_rejects_malformed_input(client, monkeypatch, start, end):
    monkeypatch.setattr(events_service, "load_events_configuration",
                        lambda: {"timezone": "Europe/London"})
    params = {k: v for k, v in (("start_date", start), ("end_date", end)) if v is not None}
    response = client.get("/api/events/", query_string=params, headers=AUTH)
    assert response.status_code == 400
    assert response.get_json() == {"success": False, "message": "A valid event date range is required."}


def test_events_range_of_31_days_is_valid():
    result = events_service.validate_event_date_range("2026-12-01", "2026-12-31", "Europe/London")
    assert len(result["requested_dates"]) == 31


# ---- reports -----------------------------------------------------------

@pytest.mark.parametrize("query", [
    "selected_date=2026-10-32&days_ahead=7", "selected_date=1999-01-01&days_ahead=7",
    "selected_date=2026-10-20&days_ahead=abc", "selected_date=2026-10-20&days_ahead=8",
    "selected_date=" + "9" * 3000, "days_ahead=7", "selected_date=20261020",
])
def test_report_query_rejects_malformed_input(client, monkeypatch, query):
    import app.controllers.report_controller as report_controller
    monkeypatch.setattr(report_controller, "generate_management_report", unreachable)
    response = client.get(f"/api/reports/management?{query}", headers=AUTH)
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "INVALID_REPORT_PARAMETERS"


@pytest.mark.parametrize("body", [
    {"selected_date": "2026-10-22", "days_ahead": 7, "snapshot": {"forged": True}},
    {"selected_date": "2026-10-22", "days_ahead": 7.5}, {"selected_date": 20261022, "days_ahead": 7},
    {"selected_date": "1999-01-01", "days_ahead": 7}, {"selected_date": "2026-10-22", "days_ahead": [7]},
    [], "x", None, {},
])
def test_report_history_save_rejects_malformed_body(client, monkeypatch, body):
    monkeypatch.setattr(history_controller, "generate_management_report", unreachable)
    response = client.post("/api/reports/history", json=body, headers=AUTH)
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "INVALID_REPORT_PARAMETERS"


@pytest.mark.parametrize("body", [{"format": "pdf", "x": 1}, {"format": "exe"}, {"format": ["pdf"]}, [], None])
def test_report_download_link_rejects_malformed_body(client, monkeypatch, body):
    monkeypatch.setattr(history_controller, "report_exists", unreachable)
    response = client.post("/api/reports/history/1/download-link", json=body, headers=AUTH)
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "INVALID_REPORT_FORMAT"


def test_report_too_large_still_returns_report_too_large(client, monkeypatch):
    from app.services.report_history_service import ReportHistoryError
    monkeypatch.setattr(history_controller, "generate_management_report", lambda **p: {"metadata": p})
    monkeypatch.setattr(history_controller, "generate_report_pdf", lambda r: b"%PDF")
    monkeypatch.setattr(history_controller, "generate_report_csv", lambda r: b"a")

    def too_large(*args):
        raise ReportHistoryError("This report is too large to save.")
    monkeypatch.setattr(history_controller, "save_report", too_large)
    response = client.post("/api/reports/history", json={"selected_date": "2026-10-22", "days_ahead": 7}, headers=AUTH)
    assert response.status_code == 413
    assert response.get_json()["error"]["code"] == "REPORT_TOO_LARGE"


# ---- staff and profile -------------------------------------------------

# #81 P3: access follows the job role and every personal/employment field is mandatory.
VALID_REGISTRATION = {"given_name": "Sam", "family_name": "Cook", "email": "sam@example.com",
                      "password": "a long private password", "password_confirmation": "a long private password",
                      "staff_role_id": "2", "date_of_birth": "1995-04-12", "passport_number": "TEST000001",
                      "address_line1": "1 Example Street", "city": "Testville", "postcode": "SW1A 1AA",
                      "start_date": "2026-12-01", "salary_type": "hourly", "salary_amount": "13.25",
                      "probation_months": 3}


def test_staff_registration_accepts_frontend_payload(client, monkeypatch):
    monkeypatch.setattr(staff_controller, "create_staff_with_profile", lambda values, actor: {"staff": {"id": 9}})
    assert client.post("/api/staff/registrations", json=VALID_REGISTRATION, headers=AUTH).status_code == 201


@pytest.mark.parametrize("change", [
    {"extra": 1}, {"given_name": ""}, {"given_name": "n" * 101}, {"given_name": 5},
    {"email": "e" * 250 + "@example.com"}, {"email": "not-an-email"},
    {"password": "short", "password_confirmation": "short"}, {"staff_role_id": "abc"},
    {"application_role": "root"}, {"full_name": "Sam Cook"}, {"passport_number": "12"},
    {"date_of_birth": "12/04/1995"}, {"salary_amount": "-1"}, {"probation_months": 13},
])
def test_staff_registration_rejects_malformed_input(client, monkeypatch, change):
    monkeypatch.setattr(staff_controller, "create_staff_with_profile", unreachable)
    response = client.post("/api/staff/registrations", json={**VALID_REGISTRATION, **change}, headers=AUTH)
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "INVALID_STAFF_FIELDS"


@pytest.mark.parametrize("body", [[], "x", None, {}])
def test_staff_writes_reject_non_object_bodies(client, monkeypatch, body):
    monkeypatch.setattr(staff_controller, "create_staff_with_profile", unreachable)
    monkeypatch.setattr(staff_controller, "update_staff_profile", unreachable)
    monkeypatch.setattr(staff_controller, "change_staff_status", unreachable)
    for method, path in (("post", "/api/staff/registrations"), ("patch", "/api/staff/3"),
                         ("patch", "/api/staff/3/status")):
        response = getattr(client, method)(path, json=body, headers=AUTH)
        assert response.status_code == 400
        assert response.get_json()["error"]["code"] == "INVALID_STAFF_FIELDS"


def test_staff_update_and_status_unknown_fields_and_valid_payload(client, monkeypatch):
    monkeypatch.setattr(staff_controller, "update_staff_profile", lambda uid, values, version, actor: {"id": uid})
    monkeypatch.setattr(staff_controller, "change_staff_status", lambda uid, status, actor: {"id": uid})
    frontend_edit = {"given_name": "Alex", "staff_role_id": 2, "expected_updated_at": "2026-12-01T10:00:00+00:00"}
    assert client.patch("/api/staff/3", json=frontend_edit, headers=AUTH).status_code == 200
    assert client.patch("/api/staff/3", json={**frontend_edit, "application_role": "staff"}, headers=AUTH).status_code == 400
    assert client.patch("/api/staff/3", json={"given_name": "Alex"}, headers=AUTH).status_code == 400
    assert client.patch("/api/staff/3", json={**frontend_edit, "status": "active"}, headers=AUTH).status_code == 400
    assert client.patch("/api/staff/3/status", json={"status": "suspended"}, headers=AUTH).status_code == 200
    assert client.patch("/api/staff/3/status", json={"status": "active", "x": 1}, headers=AUTH).status_code == 400


@pytest.mark.parametrize("body", [
    {"full_name": "A"}, {"full_name": "n" * 121}, {"full_name": 12}, {"full_name": None},
    {"full_name": "Sam Cook", "role": "manager"}, {}, [], None,
])
def test_profile_update_rejects_malformed_input(client, monkeypatch, body):
    monkeypatch.setattr(auth_controller, "update_own_profile", unreachable)
    response = client.patch("/api/auth/profile", json=body, headers=AUTH)
    assert response.status_code == 400
    assert response.get_json()["error"]["code"] == "INVALID_PROFILE"


def test_profile_update_valid_and_failure_is_safe(client, monkeypatch):
    monkeypatch.setattr(auth_controller, "update_own_profile", lambda uid, name: name)
    response = client.patch("/api/auth/profile", json={"full_name": "  Sam Cook "}, headers=AUTH)
    assert response.status_code == 200 and response.get_json()["user"]["full_name"] == "Sam Cook"

    def boom(uid, name):
        raise RuntimeError(SENTINEL)
    monkeypatch.setattr(auth_controller, "update_own_profile", boom)
    response = client.patch("/api/auth/profile", json={"full_name": "Sam Cook"}, headers=AUTH)
    assert response.status_code == 500 and SENTINEL not in response.get_data(as_text=True)


# ---- path dates and booking update order (#8 follow-up) ----------------

BAD_PATH_DATES = ["2026-02-30", "20261103", "garbage", "1999-01-01", "2101-01-01"]


@pytest.mark.parametrize("bad", BAD_PATH_DATES)
def test_demand_path_date_rejects_bad_dates_before_database(client, monkeypatch, bad):
    monkeypatch.setattr(demand_controller, "get_demand_record_by_date", unreachable)
    monkeypatch.setattr(demand_controller, "delete_demand_record", unreachable)
    for response in (client.get(f"/api/demand/date/{bad}", headers=AUTH),
                     client.delete(f"/api/demand/date/{bad}", headers=AUTH)):
        assert response.status_code == 400
        assert bad not in response.get_data(as_text=True)


def test_demand_path_date_valid_keeps_behavior(client, monkeypatch):
    seen = []
    monkeypatch.setattr(demand_controller, "get_demand_record_by_date",
                        lambda d: seen.append(d) or {"date": d})
    monkeypatch.setattr(demand_controller, "delete_demand_record", lambda d: 0)
    assert client.get("/api/demand/date/2026-11-03", headers=AUTH).get_json() == {"date": "2026-11-03"}
    assert seen == ["2026-11-03"]
    assert client.delete("/api/demand/date/2026-11-03", headers=AUTH).status_code == 404
    monkeypatch.setattr(demand_controller, "delete_demand_record", lambda d: 1)
    assert client.delete("/api/demand/date/2026-11-03", headers=AUTH).status_code == 200


def test_demand_path_date_authorization_runs_first(client, monkeypatch):
    monkeypatch.setattr(demand_controller, "delete_demand_record", unreachable)
    assert client.delete("/api/demand/date/garbage").status_code == 401


@pytest.mark.parametrize("bad", BAD_PATH_DATES)
def test_staff_cost_date_rejects_bad_dates_before_database(client, monkeypatch, bad):
    import app.controllers.staff_cost_controller as staff_cost_controller
    monkeypatch.setattr(staff_cost_controller, "get_staff_cost_forecast_by_date_service", unreachable)
    response = client.get(f"/api/staff-cost/date/{bad}", headers=AUTH)
    assert response.status_code == 400 and bad not in response.get_data(as_text=True)


def test_staff_cost_date_valid_keeps_behavior(client, monkeypatch):
    import app.controllers.staff_cost_controller as staff_cost_controller
    monkeypatch.setattr(staff_cost_controller, "get_staff_cost_forecast_by_date_service",
                        lambda d: [{"forecast_date": d}])
    response = client.get("/api/staff-cost/date/2026-11-03", headers=AUTH)
    assert response.status_code == 200 and response.get_json() == [{"forecast_date": "2026-11-03"}]


@pytest.mark.parametrize("bad", BAD_PATH_DATES)
def test_actual_correct_rejects_bad_path_dates(client, monkeypatch, bad):
    monkeypatch.setattr(accuracy_controller, "correct_actual", unreachable)
    body = {"actual_covers": 3, "reason": "because"}
    response = client.patch(f"/api/staff-cost/actuals/{bad}", json=body, headers=AUTH)
    assert response.status_code == 400 and bad not in response.get_data(as_text=True)


def test_actual_correct_valid_path_date_reaches_service(client, monkeypatch):
    monkeypatch.setattr(accuracy_controller, "correct_actual",
                        lambda d, c, r, u: {"service_date": d, "actual_covers": c})
    response = client.patch("/api/staff-cost/actuals/2026-01-05",
                            json={"actual_covers": 3, "reason": "because"}, headers=AUTH)
    assert response.status_code == 200 and response.get_json()["service_date"] == "2026-01-05"


def test_booking_update_missing_booking_is_404_even_with_invalid_body(client, monkeypatch):
    monkeypatch.setattr(booking_controller, "fetch_booking_by_id_service", lambda booking_id: None)
    monkeypatch.setattr(booking_controller, "update_booking_and_sync_features", unreachable)
    for body in ({"party_size": 0}, {"unexpected": 1}, {"booking_date": "garbage"}, {"party_size": 2}):
        assert client.put("/api/booking/1", json=body, headers=AUTH).status_code == 404


def test_booking_update_authorization_runs_before_lookup(client, monkeypatch):
    monkeypatch.setattr(booking_controller, "fetch_booking_by_id_service", unreachable)
    assert client.put("/api/booking/1", json={"party_size": 0}).status_code == 401
