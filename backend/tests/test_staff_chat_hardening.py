"""Staff-chat endpoint authorization, throttling and budget boundaries.

#81 P5 moved the service state-machine tests to test_staff_chat_81.py."""
import copy
import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from flask import Flask, g
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.api.staff_route import staff_bp
from app.controllers import staff_chat_controller as controller
from app.services import staff_chat_service as service
from app.services import auth_rate_limit_service as limits
from app.services.staff_service import DuplicateStaff, StaffConflict, StaffNotFound
from app.services.staff_validation_service import StaffValidationError


@pytest.fixture
def client(monkeypatch):
    app = Flask(__name__)
    app.config["ROLE"] = "manager"
    app.register_blueprint(staff_bp, url_prefix="/staff")
    @app.before_request
    def actor():
        if app.config["ROLE"]: g.current_user = {"id": 7, "role": app.config["ROLE"]}
    monkeypatch.setattr(controller, "reserve_staff_chat_attempt", lambda _: 0)
    return app.test_client()


@pytest.mark.parametrize("role,expected", [(None, 401), ("staff", 403), ("supervisor", 403)])
def test_all_chat_endpoints_deny_restricted_roles(client, role, expected):
    client.application.config["ROLE"] = role
    action_id = uuid.uuid4()
    for method, path in [("GET", "/chat-lookup?query=Ann"), ("GET", "/chat-actions/current"),
                         ("POST", "/chat-actions"), ("GET", f"/chat-actions/{action_id}"),
                         ("PATCH", f"/chat-actions/{action_id}"), ("POST", f"/chat-actions/{action_id}/review"),
                         ("POST", f"/chat-actions/{action_id}/confirm"), ("DELETE", f"/chat-actions/{action_id}"), ("POST", f"/chat-actions/{action_id}/documents"),
                         ("POST", "/chat-model-budget")]:
        assert client.open("/staff" + path, method=method, json={}).status_code == expected


def test_controller_errors_do_not_log_request_or_sql_parameters(client, monkeypatch, caplog):
    def fail(*_): raise SQLAlchemyError("private@example.com secret-password SQL parameters")
    monkeypatch.setattr(controller, "create_action", fail)
    response = client.post("/staff/chat-actions", json={"kind": "register"})
    assert response.status_code == 503
    assert "private@example.com" not in caplog.text and "secret-password" not in caplog.text
    assert "Staff-chat request failed (database)" in caplog.text


def test_actions_throttled_with_retry_after(client, monkeypatch):
    monkeypatch.setattr(controller, "reserve_staff_chat_attempt", lambda _: 30)
    response = client.get("/staff/chat-actions/current")
    assert response.status_code == 429 and response.headers["Retry-After"] == "30"


def test_review_and_cancel_reject_bodies(client, monkeypatch):
    monkeypatch.setattr(controller, "review_action", lambda *_: pytest.fail("Unexpected review"))
    monkeypatch.setattr(controller, "cancel_action", lambda *_: pytest.fail("Unexpected cancel"))
    action_id = uuid.uuid4()
    assert client.post(f"/staff/chat-actions/{action_id}/review", json={"confirm": True}).status_code == 400
    assert client.delete(f"/staff/chat-actions/{action_id}", json={"confirm": True}).status_code == 400


def test_model_budget_rejects_payloads_and_returns_allowance(client, monkeypatch):
    calls = []
    monkeypatch.setattr(controller, "reserve_chat_model_attempt", lambda actor: calls.append(actor) or 0)
    assert client.post("/staff/chat-model-budget", json={"message": "private text"}).status_code == 400
    assert client.post("/staff/chat-model-budget", data="hello", content_type="text/plain").status_code == 400
    response = client.post("/staff/chat-model-budget", json={})
    assert response.status_code == 200 and response.get_json()["allowed"] is True
    assert calls == [7] and response.headers["Cache-Control"] == "no-store"


def test_model_budget_throttle_or_storage_failure_never_grants_allowance(client, monkeypatch, caplog):
    monkeypatch.setattr(controller, "reserve_chat_model_attempt", lambda _: 3600)
    response = client.post("/staff/chat-model-budget", json={})
    assert response.status_code == 429 and response.headers["Retry-After"] == "3600"
    def fail(_): raise SQLAlchemyError("private input and secret-token")
    monkeypatch.setattr(controller, "reserve_chat_model_attempt", fail)
    response = client.post("/staff/chat-model-budget", json={})
    assert response.status_code == 503 and "allowed" not in response.get_json()
    assert "secret-token" not in caplog.text


def test_model_reservation_enforces_all_three_caps(monkeypatch):
    class Transaction:
        def __enter__(self): return self
        def __exit__(self, *_): return False
    class Sessions:
        def begin(self): return Transaction()
    monkeypatch.setattr(limits, "SessionLocal", Sessions())
    monkeypatch.setattr(limits, "_maybe_prune", lambda *_: None)
    calls = []
    monkeypatch.setattr(limits, "_reserve", lambda db, policy, key, now: calls.append((policy.scope, policy.allowed_attempts, key)) or 0)
    assert limits.reserve_chat_model_attempt(7) == 0
    assert calls == [("chat_model_actor_minute", 5, "7"), ("chat_model_actor_day", 50, "7"), ("chat_model_global_day", 200, "all_managers")]
    calls.clear()
    monkeypatch.setattr(limits, "_reserve", lambda db, policy, key, now: calls.append(policy.scope) or 60)
    assert limits.reserve_chat_model_attempt(7) == 60 and calls == ["chat_model_actor_minute"]
