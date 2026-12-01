"""Load the #81 fictitious staff seed into a LOCAL database only.

Usage (from the repository root, with the backend virtualenv active):

    python supabase/seed/load_staff_81_fictitious.py [--port 54322] \
        [--dbname postgres] [--user postgres]

The loader accepts no database URL and no connection string. It always connects
to 127.0.0.1 (host passed to psycopg2 as a keyword, never as a DSN), after
removing every PG* variable from the process environment so libpq cannot be
redirected to another host, service or password file. DATABASE_URL and
SEED_DATABASE_URL are ignored.

Options:
    --port N                   server port, 1-65535 (default 54322)
    --dbname NAME              database name, letters/digits/underscore (default postgres)
    --user NAME                role name, letters/digits/underscore (default postgres)
    --out-dir DIR              where the generated sample PDFs are written
                               (default .local/staff_81_samples, git-ignored)
    --allow-existing-users     run although users with other email domains exist
    --pdf-only                 write the PDFs and print the manifest; no database

Environment (read before PG* variables are cleared):
    RFS_LOCAL_SEED_DB_PASSWORD  password of the local database role, if it has one
    RFS_SEED_LOCAL_PASSWORD     (12+ characters) makes the 15 seeded accounts
                                active with that password for local role testing.
                                It is hashed here and never printed or stored.
                                Without it the accounts are inactive with an
                                unusable password hash.

Every PDF is marked FICTITIOUS SAMPLE. No bucket or remote service is used.
"""

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEED_SQL = HERE / "staff_81_fictitious.sql"
DOC_TYPES = ("passport", "right_to_work", "tax_number", "employment_contract", "cv")
EMPLOYEE_COUNT = 15
NO_CONTRACT = (9, "employment_contract")  # Contract outstanding sample (PM Q1)
LOCAL_HOST = "127.0.0.1"
DEFAULT_PORT = 54322
IDENTIFIER = re.compile(r"[A-Za-z0-9_]{1,63}")


class SeedRefused(RuntimeError):
    """The seed was refused; the message never contains credentials."""


def validate_port(value):
    """Return ``value`` as an int from 1 to 65535 or raise SeedRefused."""
    text = str(value).strip()
    if isinstance(value, bool) or not text.isascii() or not text.isdigit() or not 1 <= int(text) <= 65535:
        raise SeedRefused("The port must be a whole number from 1 to 65535.")
    return int(text)


def validate_identifier(value, label):
    """Return a database or role name made of letters, digits and underscores."""
    if not isinstance(value, str) or not IDENTIFIER.fullmatch(value):
        raise SeedRefused(f"The {label} must be 1-63 letters, digits or underscores.")
    return value


def clear_libpq_environment(environ=None):
    """Delete every PG* variable so libpq cannot be redirected; return the names."""
    environ = os.environ if environ is None else environ
    removed = sorted(name for name in list(environ) if name.upper().startswith("PG"))
    for name in removed:
        del environ[name]
    return removed


def _pdf_escape(text):
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build_sample_pdf(lines):
    """Return a small valid one-page PDF (bytes) with the given text lines."""
    content = ["BT", "/F1 16 Tf", "72 760 Td", "20 TL"]
    for line in lines:
        content.append(f"({_pdf_escape(line)}) Tj T*")
    content.append("ET")
    stream = "\n".join(content).encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode() + b"0000000000 65535 f \n"
    for offset in offsets:
        out += f"{offset:010d} 00000 n \n".encode()
    out += (f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
            f"startxref\n{xref}\n%%EOF\n").encode()
    return bytes(out)


def sample_documents():
    """Yield (employee number, doc type) for every sample document."""
    for number in range(1, EMPLOYEE_COUNT + 1):
        for doc_type in DOC_TYPES:
            if (number, doc_type) != NO_CONTRACT:
                yield number, doc_type


def write_sample_pdfs(out_dir):
    """Write every PDF under ``out_dir`` and return the hash/size manifest."""
    out_dir = Path(out_dir)
    manifest = {}
    for number, doc_type in sample_documents():
        data = build_sample_pdf([
            "FICTITIOUS SAMPLE",
            "Not a real document. Local test data only.",
            f"Document: {doc_type.replace('_', ' ')}",
            f"Fictitious employee {number:02d}",
        ])
        folder = out_dir / f"staff81.{number:02d}"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"FICTITIOUS_SAMPLE_{doc_type}.pdf").write_bytes(data)
        manifest[f"{number:02d}:{doc_type}"] = {
            "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
    return manifest


def _password_hash(environ):
    password = environ.get("RFS_SEED_LOCAL_PASSWORD", "")
    if not password:
        return ""
    if len(password) < 12:
        raise SeedRefused("RFS_SEED_LOCAL_PASSWORD must be at least 12 characters.")
    from werkzeug.security import generate_password_hash
    return generate_password_hash(password)


def load(out_dir, port=DEFAULT_PORT, dbname="postgres", user="postgres",
         allow_existing_users=False, environ=None, connect=None):
    """Validate the options, write PDFs and run the seed in one transaction.

    Connects to 127.0.0.1 only, with keyword arguments and never a DSN string.
    """
    environ = os.environ if environ is None else environ
    port = validate_port(port)
    dbname = validate_identifier(dbname, "database name")
    user = validate_identifier(user, "role name")
    # Read the local secrets first, then remove every PG* variable.
    db_password = environ.get("RFS_LOCAL_SEED_DB_PASSWORD", "")
    password_hash = _password_hash(environ)
    clear_libpq_environment(environ)
    manifest = write_sample_pdfs(out_dir)
    if connect is None:
        import psycopg2
        connect = psycopg2.connect
    settings = {"host": LOCAL_HOST, "port": port, "dbname": dbname, "user": user,
                "connect_timeout": 5}
    if db_password:
        settings["password"] = db_password
    conn = connect(**settings)
    try:
        with conn, conn.cursor() as cur:
            for name, value in (
                ("app.seed81_local", "LOCAL_ONLY"),
                ("app.seed81_allow_users", "yes" if allow_existing_users else ""),
                ("app.seed81_password_hash", password_hash),
                ("app.seed81_manifest", json.dumps(manifest, separators=(",", ":"))),
            ):
                cur.execute("SELECT set_config(%s, %s, false)", (name, value))
            cur.execute(SEED_SQL.read_text(encoding="utf-8"))
    finally:
        conn.close()
    return {"employees": EMPLOYEE_COUNT, "documents": len(manifest),
            "active": bool(password_hash)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--port", default=str(DEFAULT_PORT))
    parser.add_argument("--dbname", default="postgres")
    parser.add_argument("--user", default="postgres")
    parser.add_argument("--out-dir", default=str(Path(".local") / "staff_81_samples"))
    parser.add_argument("--allow-existing-users", action="store_true")
    parser.add_argument("--pdf-only", action="store_true")
    args = parser.parse_args(argv)
    if args.pdf_only:
        print(json.dumps(write_sample_pdfs(args.out_dir), indent=1))
        return 0
    try:
        result = load(args.out_dir, args.port, args.dbname, args.user, args.allow_existing_users)
    except SeedRefused as error:
        print(f"Refused: {error}", file=sys.stderr)
        return 2
    print(f"Seeded {result['employees']} fictitious employees and {result['documents']} sample PDFs "
          f"({'active, local password' if result['active'] else 'inactive, unusable password'}).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
