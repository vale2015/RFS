import os

from flask import Flask, request, g, jsonify
from flask_cors import CORS
from werkzeug.exceptions import RequestEntityTooLarge

from app.api.auth_route import auth_bp
from app.api.booking_route import booking_bp
from app.api.dashboard_route import dashboard_bp
from app.api.demand_route import demand_bp
from app.api.events_route import events_bp
from app.api.health_route import health_bp
from app.api.staff_cost_route import staff_cost_bp
from app.api.staffing_rules_route import staffing_rules_bp
from app.api.weather_route import weather_bp
from app.api.report_route import reports_bp
from app.api.staff_route import staff_bp
from app.api.me_route import me_bp
from app.api.notification_route import notification_bp
from app.middleware.auth_middleware import require_authenticated_request
from app.utils.request_validation import (
    MAX_REQUEST_BODY_BYTES,
    body_limit_for_request,
    length_required_response,
    request_too_large_response,
)
from app.services.permission_service import has_permission,VIEW_DASHBOARD,MANAGE_BOOKINGS,VIEW_FORECASTS,VIEW_REPORTS,MANAGE_STAFFING_RULES,MANAGE_STAFF_ACCOUNTS


# Blueprints containing private restaurant data.
PROTECTED_BLUEPRINTS = {
    demand_bp.name,
    dashboard_bp.name,
    booking_bp.name,
    staff_cost_bp.name,
    staffing_rules_bp.name,
    weather_bp.name,
    events_bp.name,
    reports_bp.name,
    staff_bp.name,
    notification_bp.name,
    me_bp.name,  # #84: own data; permission is checked per view, not per blueprint
}

BLUEPRINT_PERMISSIONS = {
    dashboard_bp.name: VIEW_DASHBOARD,
    booking_bp.name: MANAGE_BOOKINGS,
    demand_bp.name: VIEW_FORECASTS,
    staff_cost_bp.name: VIEW_FORECASTS,
    weather_bp.name: VIEW_FORECASTS,
    events_bp.name: VIEW_FORECASTS,
    reports_bp.name: VIEW_REPORTS,
    staffing_rules_bp.name: MANAGE_STAFFING_RULES,
    staff_bp.name: MANAGE_STAFF_ACCOUNTS,
}


# Matches the Vercel platform default so the deployed value is not weakened.
HSTS_POLICY = "max-age=63072000; includeSubDomains; preload"

# The API needs no powerful browser features.
PERMISSIONS_POLICY = (
    "accelerometer=(), browsing-topics=(), camera=(), display-capture=(), "
    "geolocation=(), gyroscope=(), magnetometer=(), microphone=(), "
    "payment=(), usb=()"
)


def _is_https_request():
    # Vercel and other proxies terminate TLS and report the original scheme.
    if request.is_secure:
        return True
    forwarded_proto = request.headers.get("X-Forwarded-Proto", "")
    return forwarded_proto.split(",")[0].strip().lower() == "https"


def create_app():
    # Create the main Flask application.
    app = Flask(__name__)

    # Reject oversized request bodies before they are parsed (#8).
    app.config["MAX_CONTENT_LENGTH"] = MAX_REQUEST_BODY_BYTES

    @app.errorhandler(413)
    def request_too_large(_error):
        return jsonify(request_too_large_response()), 413

    frontend_url = os.environ.get(
        "FRONTEND_URL",
        "http://localhost:3000",
    )

    # Remove duplicate origins when FRONTEND_URL is localhost.
    allowed_origins = list(
        dict.fromkeys([
            "http://localhost:3000",
            frontend_url,
        ])
    )

    # Allow requests only from the local and deployed Next.js frontend.
    CORS(
        app,
        resources={
            r"/api/*": {
                "origins": allowed_origins,
            }
        },
        methods=[
            "GET",
            "POST",
            "PUT",
            "PATCH",
            "DELETE",
            "OPTIONS",
        ],
        allow_headers=[
            "Content-Type",
            "Authorization",
        ],
    )

    # Controllers wrap body parsing in broad exception handlers, so enforce the
    # limit up front: declared sizes are checked here and undeclared (chunked)
    # bodies are read once, with Werkzeug enforcing MAX_CONTENT_LENGTH.
    @app.before_request
    def enforce_request_body_limit():
        if request.method in ("GET", "HEAD", "OPTIONS"):
            return None
        # #81: only the allowlisted document upload view gets a larger,
        # still bounded limit, and it must declare its size up front so an
        # unauthenticated caller cannot stream a large body before auth runs.
        limit = body_limit_for_request(request.method, request.endpoint, request.mimetype)
        if limit != MAX_REQUEST_BODY_BYTES:
            if request.content_length is None:
                return jsonify(length_required_response()), 411
            request.max_content_length = limit
        if request.content_length is not None:
            if request.content_length > limit:
                return jsonify(request_too_large_response()), 413
            return None
        try:
            request.get_data(cache=True)
        except RequestEntityTooLarge:
            return jsonify(request_too_large_response()), 413
        return None

    # Authenticate requests for protected blueprints.
    @app.before_request
    def protect_private_api_routes():
        if request.blueprint in PROTECTED_BLUEPRINTS:
            authentication_error = require_authenticated_request()
            if authentication_error:
                return authentication_error
            permission = BLUEPRINT_PERMISSIONS.get(request.blueprint)
            if permission and not has_permission(g.current_user, permission):
                return jsonify({"error":{"code":"FORBIDDEN","message":"You do not have permission to perform this action."}}),403

        return None

    # Add security headers to every response.
    @app.after_request
    def add_security_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers[
            "Referrer-Policy"
        ] = "strict-origin-when-cross-origin"
        response.headers[
            "Content-Security-Policy"
        ] = "default-src 'self'"
        response.headers["Permissions-Policy"] = PERMISSIONS_POLICY

        # Browsers ignore HSTS over plain HTTP, so only send it on HTTPS.
        if _is_https_request():
            response.headers["Strict-Transport-Security"] = HSTS_POLICY

        return response

    # Public health-check routes.
    app.register_blueprint(
        health_bp,
        url_prefix="/api/health",
    )

    # Public authentication routes.
    app.register_blueprint(
        auth_bp,
        url_prefix="/api/auth",
    )

    # Protected demand routes.
    app.register_blueprint(
        demand_bp,
        url_prefix="/api/demand",
    )

    # Protected dashboard routes.
    app.register_blueprint(
        dashboard_bp,
        url_prefix="/api/dashboard",
    )

    # Protected booking routes.
    app.register_blueprint(
        booking_bp,
        url_prefix="/api/booking",
    )

    # Protected staff-cost routes.
    app.register_blueprint(
        staff_cost_bp,
        url_prefix="/api/staff-cost",
    )

    # Protected staffing-rules routes.
    app.register_blueprint(
        staffing_rules_bp,
        url_prefix="/api/staffing-rules",
    )

    # Protected restaurant weather routes.
    app.register_blueprint(
        weather_bp,
        url_prefix="/api/weather",
    )

    # Protected nearby-event routes.
    app.register_blueprint(
        events_bp,
        url_prefix="/api/events",
    )

    app.register_blueprint(reports_bp, url_prefix="/api/reports")
    app.register_blueprint(staff_bp, url_prefix="/api/staff")
    app.register_blueprint(me_bp, url_prefix="/api/me")
    app.register_blueprint(notification_bp, url_prefix="/api/notifications")

    return app
