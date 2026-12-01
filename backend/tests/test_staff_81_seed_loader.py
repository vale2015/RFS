"""#81 P6: the fictitious-staff loader connects to 127.0.0.1 only and builds sample PDFs."""

import importlib.util
import inspect
import json
from pathlib import Path

import pytest

LOADER = Path(__file__).resolve().parents[2] / "supabase" / "seed" / "load_staff_81_fictitious.py"
spec = importlib.util.spec_from_file_location("load_staff_81_fictitious", LOADER)
loader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(loader)


class FakeCursor:
    def __init__(self, log):
        self.log = log

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def execute(self, sql, params=None):
        self.log.append((sql, params))


class FakeConn(FakeCursor):
    def cursor(self):
        return FakeCursor(self.log)

    def close(self):
        self.log.append(("closed", None))


def run_load(tmp_path, environ=None, **kwargs):
    """Run load() with a fake connect; return (result, connect calls, executed SQL log)."""
    calls, log = [], []

    def connect(*args, **kw):
        calls.append((args, kw))
        return FakeConn(log)

    result = loader.load(tmp_path, environ={} if environ is None else environ,
                         connect=connect, **kwargs)
    return result, calls, log


def test_no_url_or_dsn_interface_exists():
    assert not hasattr(loader, "assert_local_database")
    assert not hasattr(loader, "_is_local_host")
    params = inspect.signature(loader.load).parameters
    assert not {"url", "dsn", "database_url"} & set(params)
    source = LOADER.read_text(encoding="utf-8")
    code = source.split('"""', 2)[2]  # everything after the module docstring
    for forbidden in ("urlsplit", "parse_dsn", "parse_qs", "DATABASE_URL", "unquote"):
        assert forbidden not in code
    with pytest.raises(SystemExit):
        loader.main(["--database-url", "postgresql://localhost/db"])


def test_connect_receives_loopback_keywords_and_no_dsn(tmp_path):
    result, calls, log = run_load(tmp_path)
    (args, kw), = calls
    assert args == ()
    assert kw == {"host": "127.0.0.1", "port": 54322, "dbname": "postgres",
                  "user": "postgres", "connect_timeout": 5}
    assert result == {"employees": 15, "documents": 74, "active": False}
    assert ("closed", None) in log


def test_database_url_and_pg_environment_are_ignored_and_cleared(tmp_path):
    env = {
        "DATABASE_URL": "postgresql://u:p@db.example.com/prod",
        "SEED_DATABASE_URL": "postgresql://u:p@db.example.com/prod",
        "PGHOST": "%2F.evil.example", "PGHOSTADDR": "203.0.113.9", "PGSERVICE": "prod",
        "PGSERVICEFILE": "/x", "PGPASSFILE": "/y", "PGOPTIONS": "-c x=1",
        "PGSSLMODE": "require", "pgdatabase": "other", "PGPORT": "1",
    }
    _result, calls, _log = run_load(tmp_path, environ=env, port="5433")
    (_args, kw), = calls
    assert kw["host"] == "127.0.0.1" and kw["port"] == 5433 and kw["dbname"] == "postgres"
    assert not any(name.upper().startswith("PG") for name in env)
    assert "dsn" not in kw and not any("example.com" in str(v) for v in kw.values())


def test_clear_libpq_environment_removes_every_pg_variable():
    env = {"PGHOST": "a", "pgport": "1", "PGZZZ": "x", "HOME": "h", "PATH": "p"}
    assert loader.clear_libpq_environment(env) == ["PGHOST", "PGZZZ", "pgport"]
    assert env == {"HOME": "h", "PATH": "p"}


def test_pg_environment_is_really_cleared_by_default_environ(tmp_path, monkeypatch):
    monkeypatch.setenv("PGHOST", "203.0.113.9")
    monkeypatch.setenv("PGHOSTADDR", "203.0.113.9")
    loader.load(tmp_path, connect=lambda **kw: FakeConn([]))
    import os
    assert "PGHOST" not in os.environ and "PGHOSTADDR" not in os.environ


@pytest.mark.parametrize("port", [0, -1, 65536, 99999, "abc", "", "5432;host", " ", "1e3",
                                  "5 432", "٣٣٣", None, 5.5, True, "0x10"])
def test_invalid_ports_are_refused_before_connecting(tmp_path, port):
    calls = []
    with pytest.raises(loader.SeedRefused):
        loader.load(tmp_path, port=port, environ={}, connect=lambda **kw: calls.append(kw))
    assert calls == [] and not list(tmp_path.iterdir())


@pytest.mark.parametrize("value", [1, 54322, 65535, "5432", "65535"])
def test_valid_ports_are_accepted(value):
    assert loader.validate_port(value) == int(value)


@pytest.mark.parametrize("bad", ["", "a b", "db;drop", "host=evil", "a/b", "db-name",
                                 "x" * 64, "%2Fx", "naïve", "db\n", "a.b", "-c", None, 5])
@pytest.mark.parametrize("field", ["dbname", "user"])
def test_invalid_dbname_and_user_are_refused(tmp_path, field, bad):
    calls = []
    with pytest.raises(loader.SeedRefused):
        loader.load(tmp_path, environ={}, connect=lambda **kw: calls.append(kw), **{field: bad})
    assert calls == []


@pytest.mark.parametrize("good", ["postgres", "rfs_local", "A1_b2", "x" * 63])
def test_valid_identifiers_are_accepted(good):
    assert loader.validate_identifier(good, "name") == good


def test_database_password_comes_only_from_the_local_environment_variable(tmp_path):
    _r, calls, _l = run_load(tmp_path, environ={"RFS_LOCAL_SEED_DB_PASSWORD": "local-db-pw",
                                               "PGPASSWORD": "remote-secret"})
    (_a, kw), = calls
    assert kw["password"] == "local-db-pw"
    assert "remote-secret" not in str(kw)


def test_cli_refusal_exits_cleanly_without_a_traceback(capsys):
    assert loader.main(["--port", "70000"]) == 2
    assert "Refused" in capsys.readouterr().err
    assert loader.main(["--user", "a;b"]) == 2


def test_load_sets_guard_settings_without_a_password_by_default(tmp_path):
    _result, _calls, log = run_load(tmp_path)
    settings = {p[0]: p[1] for sql, p in log if p}
    assert settings["app.seed81_local"] == "LOCAL_ONLY"
    assert settings["app.seed81_password_hash"] == ""
    assert len(json.loads(settings["app.seed81_manifest"])) == 74
    assert [sql for sql, _ in log if sql.lstrip().startswith("-- #81 P6")]


def test_local_password_is_hashed_and_short_passwords_are_rejected(tmp_path):
    _r, _c, log = run_load(tmp_path, environ={"RFS_SEED_LOCAL_PASSWORD": "local-test-pass-1"})
    settings = {p[0]: p[1] for sql, p in log if p}
    assert settings["app.seed81_password_hash"] and "local-test-pass-1" not in settings["app.seed81_password_hash"]
    with pytest.raises(loader.SeedRefused):
        run_load(tmp_path, environ={"RFS_SEED_LOCAL_PASSWORD": "short"})


def test_pdf_is_valid_marked_and_deterministic():
    lines = ["FICTITIOUS SAMPLE", r"A (parenthesis) \ test"]
    pdf = loader.build_sample_pdf(lines)
    assert pdf == loader.build_sample_pdf(lines)
    assert pdf.startswith(b"%PDF-1.4") and pdf.rstrip().endswith(b"%%EOF")
    assert b"FICTITIOUS SAMPLE" in pdf
    startxref = int(pdf.split(b"startxref\n")[1].split(b"\n")[0])
    assert pdf[startxref:startxref + 4] == b"xref"
    for number in range(1, 6):  # each xref offset points at its object
        row = pdf[startxref:].split(b"\n")[2 + number].decode()
        assert pdf[int(row[:10]):].startswith(f"{number} 0 obj".encode())


def test_sample_pdfs_cover_every_required_document(tmp_path):
    manifest = loader.write_sample_pdfs(tmp_path)
    assert len(manifest) == 74  # 15 x 5 documents, minus the outstanding contract
    assert "09:employment_contract" not in manifest
    assert all(f"{n:02d}:{d}" in manifest for n in range(1, 16)
               for d in ("passport", "right_to_work", "tax_number", "cv"))
    for path in tmp_path.rglob("*.pdf"):
        assert b"FICTITIOUS SAMPLE" in path.read_bytes()
    assert all(len(v["sha256"]) == 64 and v["size"] > 0 for v in manifest.values())


def test_seed_sql_is_guarded_and_fictitious():
    sql = (LOADER.parent / "staff_81_fictitious.sql").read_text(encoding="utf-8")
    assert "app.seed81_local" in sql and "LOCAL_ONLY" in sql
    assert "example.invalid" in sql and "TEST0000" in sql
    assert "storage." not in sql
