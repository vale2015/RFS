"""Validation shared by staff controllers and account services.

#81 P5: the legacy application_role validators (validate_invitation, validate_registration, validate_update)
were removed; creation and edit validation live in staff_profile_validation.
"""
import re
from app.services.permission_service import normalize_status
MAX_EMAIL_LENGTH=254
EMAIL_RE=re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
class StaffValidationError(ValueError):
    def __init__(self,fields): super().__init__("Invalid staff account fields.");self.fields=fields
def validate_status(data):
    try:return normalize_status((data or {}).get("status"))
    except ValueError as error:raise StaffValidationError({"status":str(error)}) from error
def validate_password(data):
    data=data or {};password=data.get("password");confirmation=data.get("password_confirmation");fields={}
    if not isinstance(password,str) or len(password)<12 or len(password)>128 or not password.strip():fields["password"]="Use 12 to 128 non-blank characters."
    if password!=confirmation:fields["password_confirmation"]="Passwords must match."
    if fields:raise StaffValidationError(fields)
    return password
