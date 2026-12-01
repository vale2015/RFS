import uuid
from datetime import datetime, timedelta, timezone

import pytest
from flask import Flask, g

from app.api.staff_route import staff_bp
from app.controllers import staff_chat_controller
from app.services import staff_chat_service
from app.services.staff_service import StaffConflict
from app.services.staff_validation_service import StaffValidationError


@pytest.fixture(autouse=True)
def no_live_budget_storage(monkeypatch):
    monkeypatch.setattr(staff_chat_controller, "reserve_staff_chat_attempt", lambda _actor: 0)


def test_staff_chat_lookup_is_manager_only(monkeypatch):
    app = Flask(__name__)
    app.register_blueprint(staff_bp, url_prefix="/staff")

    @app.before_request
    def actor():
        g.current_user = {"id": 7, "role": app.config["ROLE"]}

    monkeypatch.setattr(staff_chat_controller, "lookup_staff", lambda query: {"matches": [{"id": 9, "email": "a@example.com"}], "more": False})
    app.config["ROLE"] = "supervisor"
    assert app.test_client().get("/staff/chat-lookup?query=Ann").status_code == 403
    app.config["ROLE"] = "manager"
    response = app.test_client().get("/staff/chat-lookup?query=Ann")
    assert response.status_code == 200
    assert response.get_json()["matches"][0]["id"] == 9


def test_staff_chat_create_rejects_oversized_or_non_json_body(monkeypatch):
    app = Flask(__name__)
    app.register_blueprint(staff_bp, url_prefix="/staff")

    @app.before_request
    def actor():
        g.current_user = {"id": 7, "role": "manager"}

    monkeypatch.setattr(staff_chat_controller, "create_action", lambda *_: {"action": {"id": "unused"}})
    client = app.test_client()
    assert client.post("/staff/chat-actions", data="hello", content_type="text/plain").status_code == 400
    assert client.post("/staff/chat-actions", data='{"kind":"register","padding":"' + "x" * 2050 + '"}', content_type="application/json").status_code == 400


def test_confirmation_requires_separate_explicit_decision():
    action_id = uuid.uuid4()
    for body in ({"confirm": False, "revision": 1}, {"confirm": True, "revision": "1"}):
        with pytest.raises(StaffValidationError):
            staff_chat_service.confirm_action(action_id, 7, body)
