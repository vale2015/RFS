"""Load the #81 fictitious sample staff through the live app's own API (no SQL).

Usage (dry-run is the default and writes nothing):

    python supabase/seed/load_staff_81_via_api.py            # plan only
    python supabase/seed/load_staff_81_via_api.py --apply    # create and upload

Environment (all required; never printed or logged):
    RFS_SEED_BASE_URL          frontend origin, e.g. https://example.vercel.app
    RFS_SEED_MANAGER_EMAIL     a Management user's email
    RFS_SEED_MANAGER_PASSWORD  that user's password

Flow: sign in at <base>/api/auth/login, read <base>/api/backend/staff/roles,
list existing staff, POST /staff/registrations for each missing employee, then
POST /staff/<id>/documents for each missing sample PDF. The 15 identities come
from supabase/seed/staff_81_fictitious.sql and the PDFs from
load_staff_81_fictitious.py (every PDF is marked FICTITIOUS SAMPLE). Roles are
resolved by name from the API, never by id. Only @example.invalid addresses are
ever created or touched. Each account gets a random password that is discarded,
so the accounts cannot be signed in to until a manager resets the password.
Idempotent: rerunning creates no duplicates and uploads only missing documents.
Any unexpected HTTP failure stops the run without retrying.
"""

import argparse
import importlib.util
import os
import re
import secrets
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEED_SQL = HERE / "staff_81_fictitious.sql"
LOADER_PATH = HERE / "load_staff_81_fictitious.py"
FICTITIOUS_SUFFIX = "@example.invalid"
ENV_BASE, ENV_EMAIL, ENV_PASSWORD = (
    "RFS_SEED_BASE_URL", "RFS_SEED_MANAGER_EMAIL", "RFS_SEED_MANAGER_PASSWORD")
TIMEOUT = 30
REQUIRED_DOCS = ("passport", "right_to_work", "tax_number", "cv")
_ROW = re.compile(
    r"^\s*\((\d+),\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*DATE '([\d-]+)',\s*DATE '([\d-]+)',\s*(\d+)\)",
    re.MULTILINE)


class SeedError(RuntimeError):
    """The run was refused or stopped; the message never contains secrets."""


def _load_loader():
    spec = importlib.util.spec_from_file_location("load_staff_81_fictitious", LOADER_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def employees(sql_text=None):
    """Parse the 15 fictitious identities from the seed SQL (single source of truth)."""
    text = SEED_SQL.read_text(encoding="utf-8") if sql_text is None else sql_text
    rows = []
    for n, given, family, role, dob, start, probation in _ROW.findall(text):
        number = int(n)
        rows.append({
            "n": number, "given_name": given, "family_name": family, "role_name": role,
            "email": f"staff81.{number:02d}{FICTITIOUS_SUFFIX}",
            "date_of_birth": dob, "start_date": start, "probation_months": int(probation),
            "passport_number": f"TEST0000{number:02d}",
            "address_line1": f"{number} Fictitious Way", "address_line2": f"Flat {number} (sample)",
            "city": "Testville", "postcode": "ZZ99 9ZZ", "country": "GB"})
    if len(rows) != 15:
        raise SeedError("Expected 15 fictitious employees in the seed SQL.")
    return rows


def assert_fictitious(email):
    if not isinstance(email, str) or not email.lower().endswith(FICTITIOUS_SUFFIX):
        raise SeedError("Refused: only @example.invalid addresses may be created or changed.")


def read_environment(environ=None):
    environ = os.environ if environ is None else environ
    values = [environ.get(name, "").strip() for name in (ENV_BASE, ENV_EMAIL, ENV_PASSWORD)]
    missing = [n for n, v in zip((ENV_BASE, ENV_EMAIL, ENV_PASSWORD), values) if not v]
    if missing:
        raise SeedError("Set these environment variables: " + ", ".join(missing) + ".")
    base = values[0].rstrip("/")
    if not re.fullmatch(r"https?://[^/\s?#]+", base):
        raise SeedError(f"{ENV_BASE} must be an http(s) origin with no path.")
    return base, values[1], values[2]


def _error_code(response):
    try:
        error = response.json().get("error")
    except Exception:
        return None
    if isinstance(error, dict):
        return error.get("code")
    return error if isinstance(error, str) else None


def _fail(step, response):
    code = _error_code(response)
    raise SeedError(f"{step} failed with HTTP {response.status_code}" + (f" ({code})." if code else "."))


def _json(response, step):
    try:
        return response.json()
    except Exception as error:
        raise SeedError(f"{step} returned a response that is not JSON.") from error


class Api:
    """Thin client over a requests-style session (cookie jar keeps the session)."""

    def __init__(self, base, session):
        self.base, self.session = base, session

    def login(self, email, password):
        response = self.session.post(f"{self.base}/api/auth/login", json={"email": email, "password": password},
                                     timeout=TIMEOUT)
        if response.status_code != 200:
            _fail("Sign-in", response)

    def get(self, path, step, **params):
        response = self.session.get(f"{self.base}/api/backend/{path}", params=params or None, timeout=TIMEOUT)
        if response.status_code != 200:
            _fail(step, response)
        return _json(response, step)

    def register(self, payload):
        assert_fictitious(payload["email"])
        response = self.session.post(f"{self.base}/api/backend/staff/registrations", json=payload, timeout=TIMEOUT)
        return response

    def upload(self, user_id, doc_type, filename, data):
        return self.session.post(
            f"{self.base}/api/backend/staff/{int(user_id)}/documents", data={"doc_type": doc_type},
            files={"file": (filename, data, "application/pdf")}, timeout=TIMEOUT)


def resolve_roles(roles, people):
    """Map each employee number to its API role by name (never by hard-coded id)."""
    resolved = {}
    for person in people:
        matches = [r for r in roles if r.get("role_name") == person["role_name"] and r.get("branch")]
        if len(matches) != 1:
            raise SeedError(f"Job role '{person['role_name']}' resolved to {len(matches)} API roles; expected 1.")
        resolved[person["n"]] = matches[0]
    return resolved


def registration_payload(person, role, password):
    fixed = role.get("pay_type") == "fixed"
    amount = role.get("annual_salary") if fixed else role.get("hourly_rate")
    if amount in (None, ""):
        raise SeedError(f"Job role '{role.get('role_name')}' has no pay amount in the API.")
    payload = {k: person[k] for k in (
        "given_name", "family_name", "date_of_birth", "passport_number", "address_line1", "address_line2",
        "city", "postcode", "country", "start_date", "probation_months", "email")}
    payload.update({"salary_type": "fixed" if fixed else "hourly", "salary_amount": str(amount),
                    "password": password, "password_confirmation": password,
                    "staff_role_id": role["id"]})
    return payload


def stored_types(row):
    stored = {t for t in REQUIRED_DOCS if t not in (row.get("missing_documents") or [])}
    if not row.get("contract_outstanding"):
        stored.add("employment_contract")
    return stored


def existing_by_email(api):
    rows = api.get("staff/", "Staff list", search="example.invalid").get("staff") or []
    return {str(r.get("email", "")).lower(): r for r in rows if str(r.get("email", "")).lower().endswith(FICTITIOUS_SUFFIX)}


def run(api, apply=False, out=print):
    """Plan (dry-run) or perform the load. Returns a summary dict."""
    loader = _load_loader()
    people = employees()
    roles = resolve_roles(api.get("staff/roles", "Role lookup").get("roles") or [], people)
    existing = existing_by_email(api)
    wanted = {}  # (n, doc_type) -> filename/bytes
    for number, doc_type in loader.sample_documents():
        wanted.setdefault(number, []).append(doc_type)
    summary = {"created": 0, "skipped": 0, "documents": 0, "apply": apply, "rows": []}
    for person in people:
        assert_fictitious(person["email"])
        label = f"{person['n']:02d} {person['given_name']} {person['family_name']}"
        row = existing.get(person["email"])
        if row is None:
            if apply:
                password = secrets.token_urlsafe(24)
                response = api.register(registration_payload(person, roles[person["n"]], password))
                if response.status_code != 201:
                    _fail(f"Registration of {label}", response)
                staff = (_json(response, "Registration").get("staff") or {})
                if not isinstance(staff.get("id"), int):
                    raise SeedError(f"Registration of {label} returned no account id.")
                row = {"id": staff["id"], "missing_documents": list(REQUIRED_DOCS), "contract_outstanding": True}
            summary["created"] += 1
            have, state = set(), "created" if apply else "would create"
        else:
            summary["skipped"] += 1
            have, state = stored_types(row), "exists"
        todo = [t for t in wanted[person["n"]] if t not in have]
        uploaded = 0
        for doc_type in todo:
            if not apply:
                continue
            data = loader.build_sample_pdf([
                "FICTITIOUS SAMPLE", "Not a real document. Local test data only.",
                f"Document: {doc_type.replace('_', ' ')}", f"Fictitious employee {person['n']:02d}"])
            response = api.upload(row["id"], doc_type, f"FICTITIOUS_SAMPLE_{doc_type}.pdf", data)
            if response.status_code == 409 and _error_code(response) == "DOCUMENT_CONFLICT":
                continue
            if response.status_code != 201:
                _fail(f"Upload of {doc_type} for {label}", response)
            uploaded += 1
        summary["documents"] += uploaded if apply else len(todo)
        summary["rows"].append({"label": label, "state": state, "documents": uploaded if apply else len(todo)})
    final = existing_by_email(api) if apply else existing
    for item, person in zip(summary["rows"], people):
        row = final.get(person["email"])
        item["status"] = row.get("status", "unknown") if row else "not created (dry-run)"
    verb = "" if apply else "would be "
    out(f"{'APPLY' if apply else 'DRY-RUN'}: {summary['created']} {verb}created, {summary['skipped']} skipped, "
        f"{summary['documents']} documents {verb}uploaded.")
    for item in summary["rows"]:
        out(f"  {item['label']}: {item['state']}, documents {item['documents']}, status {item['status']}")
    return summary


def main(argv=None, environ=None, session=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--apply", action="store_true", help="create accounts and upload documents (default: dry-run)")
    args = parser.parse_args(argv)
    try:
        base, email, password = read_environment(environ)
        if session is None:
            import requests
            session = requests.Session()
        api = Api(base, session)
        api.login(email, password)
        run(api, apply=args.apply)
    except SeedError as error:
        print(f"Stopped: {error}", file=sys.stderr)
        return 2
    except Exception as error:  # network or unexpected failure; never print request data
        print(f"Stopped: unexpected {type(error).__name__}.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
