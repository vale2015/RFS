from flask import current_app, jsonify, request
from app.utils.error_responses import internal_error_response
from app.utils.request_validation import (
    RequestValidationError, parse_iso_date, query_integer, reject_unknown_fields,
    require_json_object, validate_integer, validate_number,
)
from app.ml.pipelines.predict_pipeline import prediction_demand
from app.services.demand_service import (
    get_all_demand_records,
    get_latest_demand_record,
    insert_demand_record,
    get_demand_statistics,
    get_demand_record_by_date,
    delete_demand_record,
    get_weekly_demand_summary,
)

DEMAND_FIELDS = (
    "date", "same_day_covers", "walk_in_covers", "advance_covers", "avg_duration_min",
)
MAX_COVERS = 100000
MAX_DURATION_MIN = 1440


# Return all restaurant demand records from the database.
def get_demand_features():
    try:
        rows = get_all_demand_records()
        return jsonify(rows), 200
    except Exception:
        return internal_error_response("Unable to fetch demand records.")

# Return the most recent demand record.
def latest_demand():
    try:
        row = get_latest_demand_record()

        if row:
            return jsonify(row), 200

        return jsonify({"message": "No record found"}), 404

    except Exception:
        return internal_error_response("Unable to fetch latest demand record.")

# Validate the request body and insert a new demand record.
def insert_demand():
    try:
        try:
            data = require_json_object(request.get_json(silent=True),
                                       "Request body must be JSON")
            reject_unknown_fields(data, DEMAND_FIELDS)
            for field in DEMAND_FIELDS:
                if field not in data:
                    return jsonify({"error": f"Missing field: {field}"}), 400
            data["date"] = parse_iso_date(data["date"], "date").isoformat()
            for field in ("same_day_covers", "walk_in_covers", "advance_covers"):
                data[field] = validate_integer(data[field], field, 0, MAX_COVERS)
            validate_number(data["avg_duration_min"], "avg_duration_min", 0, MAX_DURATION_MIN)
        except RequestValidationError as error:
            return jsonify({"error": error.message}), 400

        result = insert_demand_record(data)
        return jsonify(result), 201

    except Exception:
        return internal_error_response("Unable to insert demand record.")

# Return summary statistics for restaurant demand data.
def demand_stats():
    try:
        row = get_demand_statistics()
        return jsonify(row), 200
    except Exception:
        return internal_error_response("Unable to fetch demand statistics.")

# Return demand data for a selected date.
def get_demand_by_date(date):
    try:
        try:
            date = parse_iso_date(date, "date").isoformat()
        except RequestValidationError as error:
            return jsonify({"error": error.message}), 400
        row = get_demand_record_by_date(date)

        if row:
            return jsonify(row), 200

        return jsonify({"message": "No record found"}), 404

    except Exception:
        return internal_error_response("Unable to fetch demand record by date.")

# Delete a demand record for a selected date.
def delete_demand(date):
    try:
        try:
            date = parse_iso_date(date, "date").isoformat()
        except RequestValidationError as error:
            return jsonify({"error": error.message}), 400
        deleted_rows = delete_demand_record(date)

        if deleted_rows == 0:
            return jsonify({"message": "No record found"}), 404

        return jsonify({"message": "Record deleted"}), 200

    except Exception:
        return internal_error_response("Unable to delete demand record.")

# Return a weekly summary of restaurant demand.
def weekly_demand():
    try:
        rows = get_weekly_demand_summary()
        return jsonify(rows), 200
    except Exception:
        return internal_error_response("Unable to fetch weekly demand summary.")

# Generate a short-term demand forecast using the trained machine learning model.
def demand_forecast():
    try:
        try:
            days_ahead = query_integer(request.args, "days_ahead", minimum=-1000, maximum=1000)
            if days_ahead is None:
                days_ahead = query_integer(request.args, "days", default=7,
                                           minimum=-1000, maximum=1000)

            selected_date = request.args.get("selected_date")
            if selected_date is None:
                selected_date = request.args.get("date")

            if days_ahead not in [7, 10]:
                return jsonify({"error": "days_ahead must be 7 or 10"}), 400

            if selected_date is not None:
                parse_iso_date(selected_date, "date")
        except RequestValidationError as error:
            if "date" in error.fields:
                return jsonify({"error": "date must be a valid ISO date"}), 400
            return jsonify({"error": "days_ahead must be 7 or 10"}), 400

        forecast = prediction_demand(days_ahead=days_ahead, selected_date=selected_date)
        return jsonify(forecast), 200
    except Exception:
        current_app.logger.exception("Unable to generate demand forecast.")
        return jsonify({"error": "Forecast is temporarily unavailable."}), 500
