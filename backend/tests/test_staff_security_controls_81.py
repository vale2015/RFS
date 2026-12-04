"""#81 P2 defensive controls: permissions, file validation, masking, audit
schema, document storage client and the upload body-limit exemption.

Synthetic data and mocked HTTP only; no database, bucket or credential.
"""
import io
import logging
import struct
import time
import zlib

import pytest
import requests

from app import create_app
from app.services import document_storage_service as ds
from app.services import permission_service as ps
from app.services import staff_audit_events as audit
from app.utils import file_validation as fv
from app.utils import request_validation as rv
from app.utils import sensitive_data as sd

NEW_PERMISSIONS = {ps.VIEW_STAFF_SENSITIVE_DATA, ps.MANAGE_STAFF_DOCUMENTS}
MANAGEMENT_ROLES = {"Owner", "Restaurant Manager", "Bar Manager", "Head Chef"}
FAKE_KEY = "test-service-credential-not-real-0123456789"
DOC_ID = "0f8fad5b-d9cb-469f-a165-70867728950e"
OTHER_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
STORAGE_KEY = f"documents/{DOC_ID}"


# ---- permissions: all 15 job roles -------------------------------------

def test_catalogue_has_the_15_plan_roles_with_unique_names():
    names = [row[0] for row in ps.JOB_ROLE_CATALOGUE]
    assert len(names) == 15 == len(set(names))
    assert {n for n, branch, _a, _l in ps.JOB_ROLE_CATALOGUE if branch == "Management"} == MANAGEMENT_ROLES


@pytest.mark.parametrize("name,branch,area,access", ps.JOB_ROLE_CATALOGUE)
def test_permission_matrix_for_every_job_role(name, branch, area, access):
    granted = set(ps.permissions_for_job_role(name))
    row = {"role_name": name, "branch": branch, "area": area, "access_level": access}
    assert ps.access_level_for_job_role(row) == access
    if name in MANAGEMENT_ROLES:
        assert access == ps.ROLE_MANAGER
        assert NEW_PERMISSIONS <= granted
        assert ps.MANAGE_STAFF_ACCOUNTS in granted
    else:
        assert not granted & NEW_PERMISSIONS
        assert ps.MANAGE_STAFF_ACCOUNTS not in granted
    if name == "Supervisor":
        assert access == ps.ROLE_SUPERVISOR
        assert granted == set(ps.permissions_for_role(ps.ROLE_SUPERVISOR))
    elif name not in MANAGEMENT_ROLES:
        assert granted == {ps.VIEW_OWN_PROFILE, ps.VIEW_OWN_DOCUMENTS, ps.VIEW_OWN_PAYSLIPS, ps.VIEW_OWN_SHIFTS, ps.REQUEST_HOLIDAY}  # #84/#88 own-data views


def test_new_permissions_held_only_by_manager_access_level():
    for role in ps.APPLICATION_ROLES:
        held = set(ps.permissions_for_role(role)) & NEW_PERMISSIONS
        assert held == (NEW_PERMISSIONS if role == ps.ROLE_MANAGER else set())
    assert not ps.has_permission(None, ps.VIEW_STAFF_SENSITIVE_DATA)
    assert not ps.has_permission({"role": "Owner"}, ps.MANAGE_STAFF_DOCUMENTS)


def test_legacy_chef_row_maps_to_mains_pass():
    assert ps.access_level_for_job_role({"role_name": "Chef", "branch": "Kitchen",
                                         "access_level": "staff"}) == ps.ROLE_STAFF


@pytest.mark.parametrize("row", [
    {"role_name": "Pizza", "branch": "Kitchen", "access_level": "manager"},       # escalated row
    {"role_name": "Supervisor", "branch": "Management", "access_level": "supervisor"},
    {"role_name": "Owner", "branch": "Management", "access_level": "staff"},      # downgraded row
    {"role_name": "Owner", "branch": "Kitchen", "access_level": "manager"},
    {"role_name": "Janitor", "branch": "Kitchen", "access_level": "staff"},
    {"role_name": "Waiter", "branch": "Front of house", "access_level": None},
    {},
])
def test_inconsistent_or_unknown_job_role_fails_closed(row):
    with pytest.raises(ValueError):
        ps.access_level_for_job_role(row)


@pytest.mark.parametrize("value", [None, "", "owner", "Kitchen Assistant", "manager"])
def test_unknown_job_role_names_fail_closed(value):
    with pytest.raises(ValueError):
        ps.access_level_for_job_role(value)


@pytest.mark.parametrize("granted", sorted(MANAGEMENT_ROLES) + ["Pizza", "Supervisor"])
def test_any_manager_may_grant_any_role_including_owner(granted):
    # PM Q2: every Management role can grant or remove every role.
    for actor_role in MANAGEMENT_ROLES:
        actor = {"role": ps.access_level_for_job_role(actor_role)}
        access = ps.authorize_role_assignment(
            actor, target_current_access=ps.ROLE_STAFF, target_status=ps.STATUS_ACTIVE,
            new_job_role=granted, active_manager_count=1)
        assert access == ps.JOB_ROLE_ACCESS[granted]


def test_manager_may_remove_owner_when_another_manager_is_active():
    assert ps.authorize_role_assignment(
        {"role": ps.ROLE_MANAGER}, target_current_access=ps.ROLE_MANAGER,
        target_status=ps.STATUS_ACTIVE, new_job_role="Waiter", active_manager_count=2) == ps.ROLE_STAFF


@pytest.mark.parametrize("actor", [None, {}, {"role": ps.ROLE_SUPERVISOR}, {"role": ps.ROLE_STAFF},
                                   {"role": "Owner"}])
def test_non_management_cannot_assign_roles(actor):
    with pytest.raises(ps.RoleAssignmentForbidden):
        ps.authorize_role_assignment(actor, target_current_access=ps.ROLE_STAFF,
                                     target_status=ps.STATUS_ACTIVE, new_job_role="Owner",
                                     active_manager_count=3)


@pytest.mark.parametrize("count", [0, 1, None])
def test_last_active_manager_guard_still_applies(count):
    with pytest.raises(ps.RoleAssignmentError) as error:
        ps.authorize_role_assignment({"role": ps.ROLE_MANAGER}, target_current_access=ps.ROLE_MANAGER,
                                     target_status=ps.STATUS_ACTIVE, new_job_role="Supervisor",
                                     active_manager_count=count)
    assert not isinstance(error.value, ps.RoleAssignmentForbidden)
    # Moving between Management roles keeps manager access, so it is allowed.
    assert ps.authorize_role_assignment({"role": ps.ROLE_MANAGER}, target_current_access=ps.ROLE_MANAGER,
                                        target_status=ps.STATUS_ACTIVE, new_job_role="Owner",
                                        active_manager_count=count) == ps.ROLE_MANAGER


def test_staff_service_keeps_last_manager_guards():
    import inspect
    from app.services import staff_service
    # #81 P5: demotion is guarded by authorize_role_assignment (used by create/edit); status changes stay here.
    assert "The last active manager cannot be demoted." in inspect.getsource(ps)
    assert "The last active manager cannot be suspended or deactivated." in inspect.getsource(staff_service)


# ---- synthetic files ---------------------------------------------------

def _png(extra=b""):
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    chunk = lambda kind, body: struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"\x00\x00\x00\x00")) + extra + chunk(b"IEND", b"")


_JPEG_SOS = b"\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00"   # one-component scan header


def _jpeg(body=b"\x00" * 32):
    """SOI, APP0 (JFIF), SOS, entropy-coded ``body`` and EOI."""
    return (b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
            + _JPEG_SOS + body + b"\xff\xd9")


def _pdf(body=b"", size=None):
    head = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" + body
    tail = b"\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"
    if size is not None:
        head += b"%" + b"0" * (size - len(head) - len(tail) - 2) + b"\n"
    return head + tail


@pytest.mark.parametrize("data,ctype,name", [
    (_pdf(), "application/pdf", "Passport scan.pdf"),
    (_jpeg(), "image/jpeg", "right_to_work.JPG"),
    (_jpeg(), "image/jpeg; charset=binary", "cv.jpeg"),
    (_png(), "image/png", "tax-number (1).png"),
])
def test_valid_documents_are_accepted(data, ctype, name):
    result = fv.validate_document_upload(data, ctype, name)
    assert result.size_bytes == len(data)
    assert len(result.sha256) == 64
    assert result.content_type == ctype.split(";")[0]
    assert result.filename.lower() == name.lower() or result.filename == name


def test_four_megabyte_limit_is_inclusive():
    exact = _pdf(size=fv.MAX_DOCUMENT_BYTES)
    assert len(exact) == fv.MAX_DOCUMENT_BYTES
    assert fv.validate_document_upload(exact, "application/pdf", "a.pdf").size_bytes == fv.MAX_DOCUMENT_BYTES
    with pytest.raises(fv.FileValidationError) as error:
        fv.validate_document_upload(exact + b"\n", "application/pdf", "a.pdf")
    assert error.value.code == "FILE_TOO_LARGE"
    assert fv.MAX_DOCUMENT_BYTES == rv.MAX_DOCUMENT_FILE_BYTES


@pytest.mark.parametrize("data,ctype,name,code", [
    (b"", "application/pdf", "a.pdf", "EMPTY_FILE"),
    ("text", "application/pdf", "a.pdf", "INVALID_FILE"),
    (b"MZ\x90\x00" + b"\x00" * 64, "application/pdf", "a.pdf", "TYPE_MISMATCH"),      # EXE as PDF
    (_png(), "image/jpeg", "a.jpg", "TYPE_MISMATCH"),                                # PNG as JPEG
    (_pdf(), "image/png", "a.png", "TYPE_MISMATCH"),
    (_pdf(), "application/pdf", "a.png", "TYPE_MISMATCH"),                           # extension lies
    (_pdf(), "application/pdf", "passport.pdf.exe", "TYPE_MISMATCH"),
    (b"<svg onload=alert(1)>", "image/svg+xml", "a.svg", "UNSUPPORTED_TYPE"),
    (b"<html></html>", "text/html", "a.html", "UNSUPPORTED_TYPE"),
    (_pdf(), "application/octet-stream", "a.pdf", "UNSUPPORTED_TYPE"),
    (_pdf(), None, "a.pdf", "UNSUPPORTED_TYPE"),
    (b"  " + _pdf(), "application/pdf", "a.pdf", "TYPE_MISMATCH"),                   # header not at 0
])
def test_forged_and_unsupported_types_are_rejected(data, ctype, name, code):
    with pytest.raises(fv.FileValidationError) as error:
        fv.validate_document_upload(data, ctype, name)
    assert error.value.code == code


_ZIP = b"PK\x03\x04" + b"\x00" * 26 + b"evil.js" + b"PK\x05\x06" + b"\x00" * 18


@pytest.mark.parametrize("data,ctype,name", [
    (_jpeg() + _ZIP, "image/jpeg", "a.jpg"),                         # JPEG + ZIP (trailing data)
    (_jpeg(b"\x00" * 8 + _ZIP), "image/jpeg", "a.jpg"),              # ZIP hidden inside JPEG
    (_jpeg(b"<script>alert(1)</script>"), "image/jpeg", "a.jpg"),    # JPEG/HTML polyglot
    (_jpeg(b"%PDF-1.7 hidden"), "image/jpeg", "a.jpg"),              # JPEG/PDF polyglot
    (_png() + b"<html>", "image/png", "a.png"),                      # data after IEND
    (_png(b"\x00\x00\x00\x08tEXt<?php x"), "image/png", "a.png"),    # PHP in a PNG chunk
    (_png()[:-12], "image/png", "a.png"),                            # truncated, no IEND
    (_pdf(b"<< /S /JavaScript /JS (app.alert(1)) >>"), "application/pdf", "a.pdf"),
    (_pdf(b"<< /S /J#61vaScript /JS (x) >>"), "application/pdf", "a.pdf"),  # escaped name
    (_pdf(b"<< /OpenAction << /S /Launch /F (cmd.exe) >> >>"), "application/pdf", "a.pdf"),
    (_pdf(b"<< /Type /EmbeddedFile >>"), "application/pdf", "a.pdf"),
    (_pdf(b"<< /XFA 5 0 R >>"), "application/pdf", "a.pdf"),
    (_pdf(b"<html><body>x</body></html>"), "application/pdf", "a.pdf"),   # PDF/HTML polyglot
    (_pdf(b"%PDF-1.4 second"), "application/pdf", "a.pdf"),               # stacked PDFs
    (_pdf() + b"\x00" * 2048, "application/pdf", "a.pdf"),                # no %%EOF near end
    (_pdf(_ZIP), "application/pdf", "a.pdf"),                             # PDF + ZIP
])
def test_polyglot_and_active_content_is_rejected(data, ctype, name):
    with pytest.raises(fv.FileValidationError) as error:
        fv.validate_document_upload(data, ctype, name)
    assert error.value.code == "UNSAFE_CONTENT"


def _obj_stream(content, filter_spec=b"/Filter /FlateDecode", extra=b"", compress=True):
    data = zlib.compress(content) if compress else content
    return (b"5 0 obj\n<< /Type /ObjStm /N 1 /First 4 " + filter_spec + extra
            + b" /Length %d >>\nstream\n" % len(data) + data + b"\nendstream\nendobj\n")


def _unsafe(data, ctype="application/pdf", name="a.pdf"):
    with pytest.raises(fv.FileValidationError) as error:
        fv.validate_document_upload(data, ctype, name)
    return error.value.code == "UNSAFE_CONTENT"


@pytest.mark.parametrize("body", [
    # File attachments without /Type /EmbeddedFile (review defect, medium).
    b"<< /Type /Annot /Subtype /FileAttachment /FS << /F (x.exe) >> >>",
    b"<< /Type /Filespec /F (x.exe) /EF << /F 2 0 R >> >>",
    b"<< /Type /Filespec /F (x.exe) /#45F << /F 2 0 R >> >>",          # escaped /EF
    b"<< /OpenAction << /JS (app.alert(1)) >> >>",                     # /JS without /S
    # Active content hidden in a compressed object stream.
    _obj_stream(b"1 0 << /S /JavaScript /JS (app.alert(1)) >>"),
    _obj_stream(b"1 0 << /S /Launch /F (cmd.exe) >>"),
    _obj_stream(b"1 0 << /Type /Filespec /EF << /F 2 0 R >> >>"),
    _obj_stream(b"1 0 << /Subtype /FileAttachment >>"),
    _obj_stream(b"1 0 << /S /J#61vaScript >>"),
    _obj_stream(b"1 0 << /OpenAction << /JS 3 0 R >> >>"),
    _obj_stream(b"1 0 << /JS (x) >>", filter_spec=b"/Filter [ /FlateDecode ]"),
    _obj_stream(b"1 0 << /JS (x) >>", filter_spec=b"", compress=False),       # unfiltered
    _obj_stream(b"1 0 << /JS (x) >>").replace(b"/Type /ObjStm ", b""),       # /First only
    _obj_stream(b"1 0 << /JS (x) >>").replace(b"/ObjStm", b"/Obj#53tm"),
    _obj_stream(b"1 0 << /JS (x) >>").replace(b">>\nstream", b">> % c\nstream"),
])
def test_pdf_attachments_and_hidden_active_content_are_rejected(body):
    assert _unsafe(_pdf(body))


@pytest.mark.parametrize("body", [
    _obj_stream(b"1 0 << /A 1 >>", filter_spec=b"/Filter /ASCIIHexDecode"),   # filter not inspectable
    _obj_stream(b"1 0 << /A 1 >>", filter_spec=b"/Filter [ /ASCII85Decode /FlateDecode ]"),
    _obj_stream(b"1 0 << /A 1 >>", extra=b" /DecodeParms << /Predictor 12 >>"),
    _obj_stream(b"1 0 << /A 1 >>").replace(b"x\x9c", b"\x00\x00", 1),          # corrupt zlib
    _obj_stream(b"1 0 << /A 1 >>").replace(b"\nendstream", b""),               # no endstream
    # A stream keyword hidden in a string must not swallow the following objects.
    b"(<< >> stream\n) << /Type /Filespec /EF << /F 2 0 R >> >> endstream",
    # An object stream the lexer cannot attribute to a stream fails closed.
    b"<< /Type /ObjStm /N 1 /First 4 >> % c\nx stream\n" + zlib.compress(b"/JS") + b"\nendstream",
    b"<(> " + _obj_stream(b"1 0 << /JS (x) >>"),                               # hex-string desync
    b"(unterminated string",
])
def test_pdf_object_streams_that_cannot_be_inspected_fail_closed(body):
    assert _unsafe(_pdf(body))


def test_pdf_object_stream_decompression_budget(monkeypatch):
    content = b"1 0 << /Type /Page >>\n" + b" " * 4096
    clean = _pdf(_obj_stream(content))
    assert fv.validate_document_upload(clean, "application/pdf", "a.pdf").size_bytes == len(clean)
    monkeypatch.setattr(fv, "MAX_PDF_OBJECT_STREAM_BYTES", len(content) - 1)
    assert _unsafe(clean)
    # The budget covers all object streams together, not each one.
    monkeypatch.setattr(fv, "MAX_PDF_OBJECT_STREAM_BYTES", len(content) + 10)
    assert _unsafe(_pdf(_obj_stream(content) + _obj_stream(content)))


def test_default_pdf_decompression_budget_rejects_a_zip_bomb():
    bomb = _pdf(_obj_stream(b"\x00" * (fv.MAX_PDF_OBJECT_STREAM_BYTES + 1)))
    assert len(bomb) < fv.MAX_DOCUMENT_BYTES
    assert _unsafe(bomb)


@pytest.mark.parametrize("body", [
    _obj_stream(b"1 0 << /Type /Page /Annots [ << /Subtype /Link /A << /S /URI /URI (https://example.invalid) >> >> ] >>"),
    b"<< /Type /Outlines /First 3 0 R /Last 3 0 R >>",                       # bookmarks use /First
    b"<< /Length 20 /Filter /FlateDecode >>\nstream\n" + zlib.compress(b"q 1 0 0 1 0 0 cm Q") + b"\nendstream",
    b"(<< >> stream\n inside a string and \\) escaped) << /Title (CV) >>",
    b"<< /Length 6 /Filter /DCTDecode >>\nstream\n/JS /EF\nendstream",      # short keys in image data
])
def test_ordinary_pdf_structures_are_still_accepted(body):
    data = _pdf(body)
    assert fv.validate_document_upload(data, "application/pdf", "a.pdf").size_bytes == len(data)


def test_stray_stream_keyword_does_not_hide_a_later_object_stream():
    # A failed dictionary/stream gap check forgets that dictionary; the next
    # real dictionary is still tracked and its object stream inspected.
    prefix = b"<< /A 1 >> x\nstream\nstream\n"
    assert _unsafe(_pdf(prefix + _obj_stream(b"1 0 << /S /JavaScript /JS (x) >>")))
    clean = _pdf(prefix + _obj_stream(b"1 0 << /Type /Page >>"))
    assert fv.validate_document_upload(clean, "application/pdf", "a.pdf").size_bytes == len(clean)


@pytest.mark.parametrize("prefix", [
    b"<<>>x\n",          # dictionary closed, junk before the stream keywords
    b"<<>>x\n<<\n",      # stream keywords inside a still-open dictionary
    b"<<>>\n<<<<\n",     # nested open dictionaries after a clean gap
    b"<<x\n",            # never-closed dictionary
])
def test_pdf_lexer_is_linear_on_repeated_stream_keywords(prefix):
    # Before the fix each stream keyword rescanned the whole gap since the
    # last dictionary, so a 4 MB file of "stream\n" took minutes.
    head = b"%PDF-1.7\n" + prefix
    tail = b"%%EOF\n"
    unit = b"stream\n"
    data = head + unit * ((fv.MAX_DOCUMENT_BYTES - len(head) - len(tail)) // len(unit)) + tail
    assert fv.MAX_DOCUMENT_BYTES - len(unit) < len(data) <= fv.MAX_DOCUMENT_BYTES
    started = time.perf_counter()
    fv.validate_document_upload(data, "application/pdf", "a.pdf")
    assert time.perf_counter() - started < 5


@pytest.mark.parametrize("data", [
    _jpeg() + b"MZ\x90\x00 payload" + b"\xff\xd9",                    # appended data ending in EOI
    _jpeg() + _jpeg(),                                                # second image appended
    _jpeg()[:-2],                                                     # no EOI
    b"\xff\xd8\xff\xe0\x00\x00" + b"\x00" * 50 + b"\xff\xd9",         # segment length below 2
    b"\xff\xd8\xff\xe0\x7f\xff" + b"\x00" * 50 + b"\xff\xd9",         # segment overruns the file
    b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00" + b"\x00" * 8 + b"\xff\xd9",
    _jpeg(b"\x12\x34").replace(_JPEG_SOS, _JPEG_SOS[:4]),             # truncated scan header
])
def test_jpeg_structure_and_trailing_data_are_enforced(data):
    assert _unsafe(data, "image/jpeg", "a.jpg")


@pytest.mark.parametrize("data", [
    _jpeg(b"\x12\xff\x00\x34\xff\xd0\x56\x78"),                         # stuffed byte and RST marker
    _jpeg() + b"\x00" * 16,                                             # zero padding after EOI
    _jpeg(b"\x11" * 8 + b"\xff\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00" + b"\x22" * 8),  # progressive scans
    b"\xff\xd8\xff\xfe\x00\x06\xff\xd9\x00\x00" + _JPEG_SOS + b"\x00" + b"\xff\xd9",   # EOI bytes in a comment
])
def test_valid_jpeg_structures_are_accepted(data):
    assert fv.validate_document_upload(data, "image/jpeg", "a.jpg").size_bytes == len(data)


@pytest.mark.parametrize("access,status", [
    ("Manager", "active"), ("manager", "ACTIVE"), (" MANAGER ", " Active "),
])
def test_last_manager_guard_normalises_access_and_status_case(access, status):
    with pytest.raises(ps.RoleAssignmentError) as error:
        ps.authorize_role_assignment({"role": ps.ROLE_MANAGER}, target_current_access=access,
                                     target_status=status, new_job_role="Waiter", active_manager_count=1)
    assert str(error.value) == "The last active manager cannot be demoted."


@pytest.mark.parametrize("access,status,count", [
    ("owner", "active", 3), (None, "active", 3), ("", "active", 3), ("manager", "enabled", 3),
    ("manager", None, 3), (7, "active", 3), ("manager", "active", "many"), ("manager", "active", 2.5),
    ("manager", "active", True), ("manager", "active", [2]),
])
def test_role_assignment_fails_closed_on_unknown_values(access, status, count):
    with pytest.raises(ps.RoleAssignmentError) as error:
        ps.authorize_role_assignment({"role": ps.ROLE_MANAGER}, target_current_access=access,
                                     target_status=status, new_job_role="Waiter", active_manager_count=count)
    assert not isinstance(error.value, ps.RoleAssignmentForbidden)
    assert "many" not in str(error.value) and "enabled" not in str(error.value)


def test_role_assignment_accepts_normalised_non_manager_targets():
    assert ps.authorize_role_assignment({"role": ps.ROLE_MANAGER}, target_current_access="Staff",
                                        target_status="INVITED", new_job_role="Supervisor",
                                        active_manager_count="2") == ps.ROLE_SUPERVISOR


def test_mask_profile_matches_keys_without_regard_to_case():
    masked = sd.mask_profile({"Authorization": "Bearer t0k", "PASSWORD": "p", "Signed-URL": "u",
                              "Storage_Key": STORAGE_KEY, "Passport_Number": "TEST000099",
                              "Date_Of_Birth": "1990-01-02", "PostCode": "ZZ99 9ZZ", "Given_Name": "Test"})
    assert masked == {"Passport_Number": "****099", "Date_Of_Birth": "**/**/****",
                      "PostCode": "ZZ99 ***", "Given_Name": "Test"}
    assert sd.changed_field_names({"Authorization": "a", "City": "X"},
                                  {"Authorization": "b", "City": "Y"}) == ["City"]


@pytest.mark.parametrize("name", [
    "../passport.pdf", "..\\passport.pdf", "/etc/passwd.pdf", "C:\\x\\a.pdf", "C:a.pdf",
    "a.pdf\x00.exe", "%2e%2e%2fpassport.pdf", "..%2Fpassport.pdf", "a%5cb.pdf", "a%00.pdf",
    "passport\u202efdp.exe", "pass\u200bport.pdf", ".htaccess", ".pdf", "~$tmp.pdf",
    "CON.pdf", "nul.pdf", "Lpt1.pdf", "file.pdf:Zone.Identifier", "noextension", "", "   ",
    None, 7, "a" * 300 + ".pdf", "\uff0e\uff0e\uff0fpassport.pdf",   # fullwidth ../ via NFKC
])
def test_filename_path_tricks_are_rejected(name):
    with pytest.raises(fv.FileValidationError) as error:
        fv.validate_document_upload(_pdf(), "application/pdf", name)
    assert error.value.code == "INVALID_FILENAME"
    assert "passport" not in error.value.message and "etc" not in error.value.message


def test_filename_cleaning_replaces_odd_characters_and_truncates():
    assert fv.clean_filename("José  <CV> & notes!.PDF") == "José _CV_ _ notes_.pdf"
    long_name = fv.clean_filename("b" * 200 + ".pdf")
    assert len(long_name) == fv.MAX_FILENAME_LENGTH and long_name.endswith(".pdf")


# ---- masking -----------------------------------------------------------

@pytest.mark.parametrize("value,expected", [
    ("TEST000012", "****012"), ("ab 12 c34 5", "****345"), ("1234", "****"), (None, "****"), ("", "****"),
])
def test_mask_passport_shows_last_three_only(value, expected):
    assert sd.mask_passport(value) == expected


def test_mask_has_fixed_shape_that_hides_length():
    assert len(sd.mask_passport("ABCDE")) == len(sd.mask_passport("ABCDEFGHIJKLMNOPQRST"))


def test_mask_profile_hides_sensitive_values_and_drops_secrets():
    profile = {"given_name": "Test", "passport_number": "TEST000099", "date_of_birth": "1990-01-02",
               "address_line1": "1 Fictional Road", "address_line2": None, "city": "Testville",
               "postcode": "ZZ99 9ZZ", "salary_amount": 42000, "salary_type": "fixed",
               "password_hash": "x", "signed_url": "https://example.invalid/s?token=t",
               "storage_key": STORAGE_KEY}
    masked = sd.mask_profile(profile)
    flat = repr(masked)
    for secret in ("TEST000099", "1990", "Fictional", "Testville", "9ZZ", "42000", "token", DOC_ID):
        assert secret not in flat
    assert masked["passport_number"] == "****099"
    assert masked["postcode"] == "ZZ99 ***"
    assert masked["address_line2"] is None
    assert masked["given_name"] == "Test" and masked["salary_type"] == "fixed"
    assert not {"password_hash", "signed_url", "storage_key"} & set(masked)


def test_changed_field_names_returns_names_not_values():
    names = sd.changed_field_names({"passport_number": "A1", "city": "X", "password": "p"},
                                   {"passport_number": "B2", "city": "X", "password": "q"})
    assert names == ["passport_number"]


# ---- audit schema ------------------------------------------------------

def test_audit_schema_defines_the_plan_actions():
    assert audit.STAFF_AUDIT_ACTIONS == {
        "staff_profile_created", "staff_profile_updated", "staff_sensitive_viewed",
        "staff_document_uploaded", "staff_document_url_issued",
        "staff_document_superseded", "staff_document_deleted",
        "staff_payslip_viewed",  # #84 adds the payslip view event
        "holiday_requested", "holiday_cancelled", "holiday_approved", "holiday_rejected"}  # #88


def test_audit_metadata_valid_events():
    assert audit.build_audit_metadata(audit.STAFF_PROFILE_UPDATED, fields=["postcode", "passport_number"],
                                      chat_action_id=DOC_ID.upper()) == {
        "fields": ["passport_number", "postcode"], "chat_action_id": DOC_ID}
    assert audit.build_audit_metadata(audit.STAFF_DOCUMENT_URL_ISSUED, document_id=DOC_ID,
                                      doc_type="passport", expires_in=60)["expires_in"] == 60
    assert audit.build_audit_metadata(audit.STAFF_DOCUMENT_UPLOADED, document_id=DOC_ID, doc_type="cv",
                                      content_type="application/pdf", size_bytes=10,
                                      chat_action_id=None) == {
        "document_id": DOC_ID, "doc_type": "cv", "content_type": "application/pdf", "size_bytes": 10}


@pytest.mark.parametrize("action,metadata", [
    ("staff_profile_viewed_everything", {"fields": ["city"]}),
    (audit.STAFF_PROFILE_UPDATED, {"fields": ["TEST000012"]}),                  # value, not name
    (audit.STAFF_PROFILE_UPDATED, {"fields": ["city"], "passport_number": "TEST000012"}),
    (audit.STAFF_PROFILE_UPDATED, {"fields": []}),
    (audit.STAFF_PROFILE_UPDATED, {"fields": "city"}),
    (audit.STAFF_SENSITIVE_VIEWED, {}),
    (audit.STAFF_DOCUMENT_URL_ISSUED, {"document_id": DOC_ID, "doc_type": "passport", "expires_in": 3600}),
    (audit.STAFF_DOCUMENT_URL_ISSUED, {"document_id": DOC_ID, "doc_type": "passport", "expires_in": 60,
                                       "url": "https://example.invalid/sign?token=TEST000012"}),
    (audit.STAFF_DOCUMENT_UPLOADED, {"document_id": "documents/../x", "doc_type": "cv",
                                     "content_type": "application/pdf", "size_bytes": 1}),
    (audit.STAFF_DOCUMENT_UPLOADED, {"document_id": DOC_ID, "doc_type": "cv",
                                     "content_type": "text/html", "size_bytes": 1}),
    (audit.STAFF_DOCUMENT_UPLOADED, {"document_id": DOC_ID, "doc_type": "cv", "content_type": "image/png",
                                     "size_bytes": 4 * 1024 * 1024 + 1}),
    (audit.STAFF_DOCUMENT_UPLOADED, {"document_id": DOC_ID, "doc_type": "cv", "content_type": "image/png",
                                     "size_bytes": True}),
    (audit.STAFF_DOCUMENT_SUPERSEDED, {"document_id": DOC_ID, "doc_type": "selfie", "replaced_by": OTHER_ID}),
    (audit.STAFF_DOCUMENT_DELETED, {"document_id": DOC_ID, "doc_type": "cv", "reason": "TEST000012"}),
])
def test_audit_metadata_rejects_values_and_unknown_keys(action, metadata):
    with pytest.raises(ValueError) as error:
        audit.build_audit_metadata(action, **metadata)
    assert "TEST000012" not in str(error.value) and "example.invalid" not in str(error.value)


# ---- document storage client (mocked HTTP) -----------------------------

class FakeResponse:
    def __init__(self, status=200, body=None):
        self.status_code = status
        self._body = body

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body


class FakeSession:
    def __init__(self, response=None, error=None):
        self.response = response or FakeResponse()
        self.error = error
        self.calls = []

    def request(self, method, url, **kwargs):
        self.calls.append((method, url, kwargs))
        if self.error:
            raise self.error
        return self.response


def _client(session, url="https://project.supabase.example"):
    return ds.storage_client_from_env({ds.ENV_STORAGE_URL: url, ds.ENV_SERVICE_KEY: FAKE_KEY}, session=session)


@pytest.mark.parametrize("environ", [
    {}, {ds.ENV_STORAGE_URL: "https://project.supabase.example"},
    {ds.ENV_SERVICE_KEY: FAKE_KEY},
    {ds.ENV_STORAGE_URL: "http://project.supabase.example", ds.ENV_SERVICE_KEY: FAKE_KEY},
    {ds.ENV_STORAGE_URL: "https://user:pw@project.supabase.example", ds.ENV_SERVICE_KEY: FAKE_KEY},
    {ds.ENV_STORAGE_URL: "https://project.supabase.example/evil?x=1", ds.ENV_SERVICE_KEY: FAKE_KEY},
    {ds.ENV_STORAGE_URL: "ftp://project.supabase.example", ds.ENV_SERVICE_KEY: FAKE_KEY},
    {ds.ENV_STORAGE_URL: "https://project.supabase.example", ds.ENV_SERVICE_KEY: "short"},
])
def test_storage_client_fails_closed_without_valid_configuration(environ):
    with pytest.raises(ds.DocumentStorageNotConfigured) as error:
        ds.storage_client_from_env(environ, session=FakeSession())
    assert FAKE_KEY not in str(error.value)


def test_storage_client_allows_local_http_and_hides_credential():
    client = _client(FakeSession(), url="http://127.0.0.1:54321/")
    assert FAKE_KEY not in repr(client) and FAKE_KEY not in str(vars(client).get("_base"))


def test_new_storage_key_has_no_personal_data():
    key = ds.new_storage_key()
    assert ds._checked_key(key) == key and key.startswith("documents/")


def test_upload_never_overwrites_and_sends_credential_only_as_header():
    session = FakeSession()
    _client(session).upload(STORAGE_KEY, _pdf(), "application/pdf")
    method, url, kwargs = session.calls[0]
    assert method == "POST"
    assert url == f"https://project.supabase.example/storage/v1/object/staff-documents/{STORAGE_KEY}"
    assert kwargs["headers"]["x-upsert"] == "false"
    assert kwargs["headers"]["Authorization"] == f"Bearer {FAKE_KEY}"
    assert kwargs["allow_redirects"] is False and kwargs["timeout"]
    assert FAKE_KEY not in url


def test_signed_url_expires_in_60_seconds_and_forces_download():
    token = "eyJhbGciOiJIUzI1NiJ9.eyJ1cmwiOiJ4In0.c2lnbmF0dXJl"
    session = FakeSession(FakeResponse(200, {"signedURL": f"/object/sign/staff-documents/{STORAGE_KEY}?token={token}"}))
    result = _client(session).create_signed_url(STORAGE_KEY, "passport.pdf")
    method, url, kwargs = session.calls[0]
    assert method == "POST" and url.endswith(f"/storage/v1/object/sign/staff-documents/{STORAGE_KEY}")
    assert kwargs["json"] == {"expiresIn": 60}
    assert result["expires_in"] == ds.SIGNED_URL_TTL_SECONDS == 60
    assert result["url"] == (f"https://project.supabase.example/storage/v1/object/sign/staff-documents/"
                             f"{STORAGE_KEY}?token={token}&download=passport.pdf")
    assert FAKE_KEY not in result["url"]


def test_signed_url_download_name_falls_back_when_unsafe():
    session = FakeSession(FakeResponse(200, {"signedURL": f"/object/sign/staff-documents/{STORAGE_KEY}?token=abc"}))
    result = _client(session).create_signed_url(STORAGE_KEY, "../x\r\nSet-Cookie: a")
    assert result["url"].endswith("&download=document")


@pytest.mark.parametrize("signed", [
    None, 5, "https://evil.example/object/sign/staff-documents/x?token=a",
    f"/object/sign/staff-documents/documents/{OTHER_ID}?token=abc",
    f"/object/sign/other-bucket/{STORAGE_KEY}?token=abc",
    f"/object/sign/staff-documents/{STORAGE_KEY}?token=abc&download=evil.html",
    f"/object/sign/staff-documents/{STORAGE_KEY}?token=",
])
def test_unexpected_signed_url_responses_are_rejected(signed):
    session = FakeSession(FakeResponse(200, {"signedURL": signed}))
    with pytest.raises(ds.DocumentStorageError):
        _client(session).create_signed_url(STORAGE_KEY)


@pytest.mark.parametrize("bad_key", ["documents/../secrets", "passport.pdf", f"{STORAGE_KEY}/../x",
                                     f"/{STORAGE_KEY}", None, f"documents/{DOC_ID.upper()}"])
def test_invalid_storage_keys_never_reach_http(bad_key):
    session = FakeSession()
    client = _client(session)
    for call in (lambda: client.upload(bad_key, b"x", "application/pdf"),
                 lambda: client.create_signed_url(bad_key), lambda: client.delete([bad_key])):
        with pytest.raises(ds.DocumentStorageError) as error:
            call()
        assert error.value.code == "INVALID_STORAGE_KEY"
    assert session.calls == []


def test_storage_errors_do_not_leak_urls_credentials_or_bodies(caplog):
    caplog.set_level(logging.DEBUG)
    leaked = requests.ConnectionError(f"https://project.supabase.example/x?token=SECRET {FAKE_KEY}")
    with pytest.raises(ds.DocumentStorageError) as error:
        _client(FakeSession(error=leaked)).create_signed_url(STORAGE_KEY)
    assert error.value.__cause__ is None and error.value.__suppress_context__
    for status, code in ((500, "STORAGE_UNAVAILABLE"), (403, "STORAGE_UNAVAILABLE"),
                         (404, "DOCUMENT_NOT_FOUND"), (409, "STORAGE_CONFLICT")):
        with pytest.raises(ds.DocumentStorageError) as error:
            _client(FakeSession(FakeResponse(status, {"message": "SECRET body"}))).create_signed_url(STORAGE_KEY)
        assert error.value.code == code
        assert "SECRET" not in str(error.value) and FAKE_KEY not in str(error.value)
    assert "SECRET" not in caplog.text and FAKE_KEY not in caplog.text and "token=" not in caplog.text


def test_delete_sends_prefixes_and_skips_empty_lists():
    session = FakeSession()
    client = _client(session)
    client.delete([])
    client.delete([STORAGE_KEY])
    assert len(session.calls) == 1
    method, url, kwargs = session.calls[0]
    assert method == "DELETE" and url.endswith("/storage/v1/object/staff-documents")
    assert kwargs["json"] == {"prefixes": [STORAGE_KEY]}


# ---- body limits: upload exemption and #8 regressions ------------------

UPLOAD_PATH = "/api/staff/7/documents"


@pytest.fixture
def upload_app(monkeypatch):
    users = {"manager": {"id": 1, "role": "manager"}, "supervisor": {"id": 2, "role": "supervisor"},
             "staff": {"id": 3, "role": "staff"}}
    monkeypatch.setattr("app.middleware.auth_middleware.decode_user_token",
                        lambda token: {"user": users[token]})
    app = create_app()

    def upload_view(user_id):
        from flask import request
        stored = request.files["file"].read()
        return {"size": len(stored)}, 201

    def other_upload_view():
        from flask import request
        return {"size": len(request.files["file"].read())}, 201

    # P3 registered the real route; swap its view for a size-reporting stub.
    app.view_functions["staff.upload_staff_document"] = upload_view
    app.add_url_rule("/api/staff/other-upload", endpoint="staff.other_upload", view_func=other_upload_view,
                     methods=["POST"])
    return app


def _multipart(size, token="manager", path=UPLOAD_PATH, client=None, method="post"):
    data = {"file": (io.BytesIO(b"%PDF-1.4" + b"0" * (size - 8)), "a.pdf", "application/pdf")}
    return getattr(client, method)(path, data=data, content_type="multipart/form-data",
                                   headers={"Authorization": f"Bearer {token}"})


def test_upload_limit_constants():
    assert rv.MAX_REQUEST_BODY_BYTES == 1024 * 1024
    assert rv.MAX_DOCUMENT_UPLOAD_BODY_BYTES < int(4.5 * 1024 * 1024)
    assert rv.DOCUMENT_UPLOAD_ENDPOINTS == frozenset({"staff.upload_staff_document", "staff.chat_upload_document"})


def test_exemption_matches_only_multipart_post_to_the_upload_endpoint():
    upload = "staff.upload_staff_document"
    assert rv.body_limit_for_request("POST", upload, "multipart/form-data") == rv.MAX_DOCUMENT_UPLOAD_BODY_BYTES
    for args in (("PUT", upload, "multipart/form-data"), ("POST", upload, "application/json"),
                 ("POST", "staff.register_staff", "multipart/form-data"), ("POST", None, "multipart/form-data"),
                 ("POST", "booking.add_booking", "multipart/form-data")):
        assert rv.body_limit_for_request(*args) == rv.MAX_REQUEST_BODY_BYTES


def test_no_existing_route_receives_the_upload_limit():
    app = create_app()
    exempt = {rule.endpoint for rule in app.url_map.iter_rules()} & rv.DOCUMENT_UPLOAD_ENDPOINTS
    assert exempt == {"staff.upload_staff_document", "staff.chat_upload_document"}


def test_upload_route_accepts_a_three_megabyte_file(upload_app):
    response = _multipart(3 * 1024 * 1024, client=upload_app.test_client())
    assert response.status_code == 201 and response.get_json()["size"] == 3 * 1024 * 1024


def test_upload_route_accepts_a_four_megabyte_file(upload_app):
    response = _multipart(rv.MAX_DOCUMENT_FILE_BYTES, client=upload_app.test_client())
    assert response.status_code == 201


def test_upload_route_rejects_bodies_over_its_own_limit(upload_app):
    response = _multipart(rv.MAX_DOCUMENT_UPLOAD_BODY_BYTES, client=upload_app.test_client())
    assert response.status_code == 413
    assert response.get_json()["error"]["code"] == "REQUEST_TOO_LARGE"


def test_upload_route_requires_declared_length(upload_app):
    from werkzeug.test import EnvironBuilder
    body = b"--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.pdf\"\r\n\r\n%PDF\r\n--x--\r\n"
    environ = EnvironBuilder(
        path=UPLOAD_PATH, method="POST", input_stream=io.BytesIO(body),
        headers={"Authorization": "Bearer manager", "Content-Type": "multipart/form-data; boundary=x",
                 "Transfer-Encoding": "chunked"}).get_environ()
    environ.pop("CONTENT_LENGTH")          # a chunked body declares no size
    environ["wsgi.input_terminated"] = True
    response = upload_app.test_client().open(environ)
    assert response.status_code == 411
    assert response.get_json()["error"]["code"] == "LENGTH_REQUIRED"


# Werkzeug caps a chunked body at MAX_CONTENT_LENGTH; depending on how the
# stream ends it raises 413 or truncates (then JSON parsing fails with 400).
# Either way no more than 1 MB is read and the route never gets 411.
@pytest.mark.parametrize("size,status", [(rv.MAX_REQUEST_BODY_BYTES + 10, (400, 413)), (600, (400,))])
def test_truly_chunked_bodies_on_other_routes_keep_the_one_megabyte_rule(upload_app, monkeypatch, size, status):
    from werkzeug.test import EnvironBuilder
    import app.controllers.booking_controller as booking_controller

    def unreachable(*_args, **_kwargs):
        raise AssertionError("an oversized or invalid body must not reach the service")
    monkeypatch.setattr(booking_controller, "create_booking_and_sync_features", unreachable)
    body = b'{"notes": "' + b"x" * size + b'"}'
    environ = EnvironBuilder(
        path="/api/booking/add", method="POST", input_stream=io.BytesIO(body),
        headers={"Authorization": "Bearer manager", "Content-Type": "application/json",
                 "Transfer-Encoding": "chunked"}).get_environ()
    environ.pop("CONTENT_LENGTH")
    environ["wsgi.input_terminated"] = True
    response = upload_app.test_client().open(environ)
    assert response.status_code in status


@pytest.mark.parametrize("method", ["put"])
def test_upload_route_other_methods_keep_one_megabyte(upload_app, method):
    response = _multipart(2 * 1024 * 1024, client=upload_app.test_client(), method=method)
    assert response.status_code == 413


def test_upload_route_json_bodies_keep_one_megabyte(upload_app):
    big = '{"notes": "' + "x" * (rv.MAX_REQUEST_BODY_BYTES + 10) + '"}'
    response = upload_app.test_client().post(UPLOAD_PATH, data=big, content_type="application/json",
                                             headers={"Authorization": "Bearer manager"})
    assert response.status_code == 413


def test_other_multipart_routes_keep_one_megabyte(upload_app):
    response = _multipart(2 * 1024 * 1024, client=upload_app.test_client(), path="/api/staff/other-upload")
    assert response.status_code == 413
    assert response.get_json()["error"]["code"] == "REQUEST_TOO_LARGE"


@pytest.mark.parametrize("path", ["/api/booking/add", "/api/staff/registrations", "/api/reports/history",
                                  "/api/auth/login", "/api/demand/"])
def test_existing_routes_still_reject_multipart_over_one_megabyte(upload_app, path):
    response = _multipart(2 * 1024 * 1024, client=upload_app.test_client(), path=path)
    assert response.status_code == 413


@pytest.mark.parametrize("token,status", [(None, 401), ("staff", 403), ("supervisor", 403)])
def test_upload_route_denies_non_management_before_reading_the_body(upload_app, token, status):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    data = {"file": (io.BytesIO(b"%PDF-1.4" + b"0" * (3 * 1024 * 1024)), "a.pdf", "application/pdf")}
    response = upload_app.test_client().post(UPLOAD_PATH, data=data, content_type="multipart/form-data",
                                             headers=headers)
    assert response.status_code == status
