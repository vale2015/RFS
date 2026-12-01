import pytest
from app.services import staff_validation_service as svc
from app.services.staff_validation_service import *
def test_legacy_application_role_validators_are_removed():
    for name in ("validate_invitation","validate_registration","validate_update"):assert not hasattr(svc,name)
@pytest.mark.parametrize("password",["short","            ","x"*129])
def test_password_policy(password):
    with pytest.raises(StaffValidationError):validate_password({"password":password,"password_confirmation":password})
def test_password_is_not_trimmed_and_must_match():
    assert validate_password({"password":" long password value ","password_confirmation":" long password value "})==" long password value "
    with pytest.raises(StaffValidationError):validate_password({"password":"long password value","password_confirmation":"different value"})
def test_status_validation():
    with pytest.raises(StaffValidationError):validate_status({"status":"bogus"})
