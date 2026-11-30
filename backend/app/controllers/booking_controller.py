from flask import current_app, request, jsonify
from app.utils.request_validation import (
    RequestValidationError, parse_iso_date, reject_unknown_fields,
    require_json_object, validate_integer, validate_string,
)
from app.services.booking_service import (
    create_booking_and_sync_features,
    fetch_all_bookings_service,
    fetch_todays_bookings_summary_service,
    fetch_booking_by_id_service,
    update_booking_and_sync_features,
    delete_booking_and_sync_features
)


# Fields the frontend sends for booking create and update.
BOOKING_FIELDS = {
    "booking_date", "booking_time", "party_size", "booking_type",
    "customer_name", "notes",
}
MAX_PARTY_SIZE = 1000
ALLOWED_BOOKING_TYPES = ["walk_in", "same_day", "advance"]


# Checks whether the provided booking date falls on a Monday.
# This is used because the restaurant is closed on Mondays.
# Returns None when the date is not a valid YYYY-MM-DD value.
def is_monday(date_string):
    try:
        return parse_iso_date(date_string, "booking_date").weekday() == 0
    except RequestValidationError:
        return None


# Validates optional text fields with the shared string rules.
# Returns an error message, or None when the value is acceptable.
def validate_text_field(value, field_name, max_length):
    try:
        validate_string(value, field_name, max_length)
    except RequestValidationError as error:
        return error.message
    return None


def _validate_party_size(value):
    return validate_integer(value, "party_size", 1, MAX_PARTY_SIZE,
                            allow_numeric_string=True)


# Handles the creation of a new booking.
def add_booking():
    try:
        try:
            data = require_json_object(request.get_json(silent=True),
                                       "Request body is required")
            reject_unknown_fields(data, BOOKING_FIELDS)
        except RequestValidationError as error:
            return jsonify({"error": error.message}), 400

        required_fields = ["booking_date", "booking_time", "party_size", "booking_type"]

        for field in required_fields:
            if field not in data or data[field] in [None, ""]:
                return jsonify({"error": f"{field} is required"}), 400

        monday_check = is_monday(data["booking_date"])

        if monday_check is None:
            return jsonify({
                "error": "Invalid booking_date format. Use YYYY-MM-DD."
            }), 400

        if monday_check:
            return jsonify({
                "error": "Bookings cannot be added on Monday because the restaurant is closed."
            }), 400

        try:
            data["party_size"] = _validate_party_size(data["party_size"])
            validate_string(data["booking_time"], "booking_time", 10, required=True)
            if not isinstance(data["booking_type"], str):
                raise RequestValidationError("Invalid booking_type. Use walk_in, same_day, or advance.")
            data["booking_type"] = data["booking_type"].strip().lower()
            if data["booking_type"] not in ALLOWED_BOOKING_TYPES:
                raise RequestValidationError("Invalid booking_type. Use walk_in, same_day, or advance.")
            validate_string(data.get("customer_name"), "customer_name", 100)
            validate_string(data.get("notes"), "notes", 500)
        except RequestValidationError as error:
            return jsonify({"error": error.message}), 400

        booking = create_booking_and_sync_features(data)

        return jsonify({
            "message": "Booking added successfully",
            "booking": booking
        }), 201

    except Exception:
        current_app.logger.exception("Unable to add booking.")
        return jsonify({"error": "Internal server error"}), 500

# Returns all bookings.
def get_all_bookings():
    try:
        # Fetch all bookings from the service layer.
        bookings = fetch_all_bookings_service()

        # Return them in JSON format.
        return jsonify({"bookings": bookings}), 200

    except Exception:
        # Avoid returning raw exception messages.
        return jsonify({"error": "Internal server error"}), 500


def get_todays_bookings_summary():
    try:
        return jsonify(fetch_todays_bookings_summary_service()), 200
    except Exception:
        return jsonify({"error": "Today's bookings are unavailable."}), 500


# Returns one booking by its ID.
def get_booking_by_id(booking_id):
    try:
        # Fetch the booking from the service layer.
        booking = fetch_booking_by_id_service(booking_id)

        # If no booking is found, return a 404 error.
        if not booking:
            return jsonify({"error": "Booking not found"}), 404

        # Return the matching booking.
        return jsonify({"booking": booking}), 200

    except Exception:
        # Avoid exposing server-side errors.
        return jsonify({"error": "Internal server error"}), 500


# Handles updates to an existing booking.
def update_booking(booking_id):
    try:
        # Look the booking up first so a missing booking is 404 even when
        # the body is invalid.
        existing_booking = fetch_booking_by_id_service(booking_id)
        if not existing_booking:
            return jsonify({"error": "Booking not found"}), 404

        # Read and validate the JSON body with the shared rules.
        try:
            data = require_json_object(request.get_json(silent=True),
                                       "Request body is required")
            reject_unknown_fields(data, BOOKING_FIELDS)
            if "party_size" in data:
                data["party_size"] = _validate_party_size(data["party_size"])
            if "booking_type" in data and data["booking_type"] not in ALLOWED_BOOKING_TYPES:
                raise RequestValidationError("Invalid booking_type")
            if "booking_time" in data:
                validate_string(data["booking_time"], "booking_time", 10, required=True)
            validate_string(data.get("customer_name"), "customer_name", 100)
            validate_string(data.get("notes"), "notes", 500)
            if "booking_date" in data and is_monday(data["booking_date"]) is None:
                raise RequestValidationError("Invalid booking_date format. Use YYYY-MM-DD.")
        except RequestValidationError as error:
            return jsonify({"error": error.message}), 400

        # Use the new booking date if provided;
        # otherwise keep the existing booking date.
        booking_date_to_check = data.get("booking_date", existing_booking["booking_date"])

        # Prevent moving a booking to Monday.
        if is_monday(str(booking_date_to_check)):
            return jsonify({
                "error": "Bookings cannot be moved to Monday because the restaurant is closed."
            }), 400

        # Pass validated data to the service layer for update and sync.
        updated_booking = update_booking_and_sync_features(booking_id, data)

        # Return the updated booking.
        return jsonify({
            "message": "Booking updated successfully",
            "booking": updated_booking
        }), 200

    except Exception:
        # Return a generic error response.
        return jsonify({"error": "Internal server error"}), 500


# Handles deletion of a booking.
def delete_booking(booking_id):
    try:
        # Ask the service layer to delete the booking and update aggregates.
        deleted = delete_booking_and_sync_features(booking_id)

        # If the booking did not exist, return 404.
        if not deleted:
            return jsonify({"error": "Booking not found"}), 404

        # Confirm successful deletion.
        return jsonify({
            "message": "Booking deleted successfully"
        }), 200

    except Exception:
        # Return a generic error instead of the raw exception.
        return jsonify({"error": "Internal server error"}), 500
