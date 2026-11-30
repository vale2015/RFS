"""Staff document upload validation (#81 P2).

Checks a single uploaded file before anything is stored: type allowlist,
declared type, extension, magic bytes, JPEG/PNG structure and trailing
data, embedded markup or archives, PDF active content and attachments, the
4 MB size limit and filename safety. The content is only inspected as
bytes. It is never rendered, converted or previewed; the only decoding is a
bounded inflate of PDF object streams so names hidden inside them are seen.
Errors carry fixed messages and never echo the filename or any content.
"""

import hashlib
import re
import unicodedata
import zlib
from dataclasses import dataclass

MAX_DOCUMENT_BYTES = 4 * 1024 * 1024
MAX_FILENAME_LENGTH = 120
# Total inflated size allowed across every PDF object stream in one file.
# Object streams hold only object text, so real documents stay far below it;
# a file that needs more is rejected rather than partly inspected.
MAX_PDF_OBJECT_STREAM_BYTES = 16 * 1024 * 1024

PDF = "application/pdf"
JPEG = "image/jpeg"
PNG = "image/png"
ALLOWED_DOCUMENT_TYPES = {
    PDF: (".pdf",),
    JPEG: (".jpg", ".jpeg"),
    PNG: (".png",),
}

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_PNG_IEND = b"\x00\x00\x00\x00IEND\xaeB`\x82"
_JPEG_SOI = b"\xff\xd8\xff"
_PDF_HEADER = re.compile(rb"%PDF-[12]\.\d")

# Markup that makes a file render as a web page or script if sniffed.
_MARKUP_MARKERS = (
    b"<script", b"<html", b"<!doctype html", b"<svg", b"<?php", b"<iframe",
    b"<object", b"<embed", b"javascript:", b"<?xml-stylesheet",
)
# PDF names that run code, open other files or carry hidden payloads. These
# long names are matched across the whole file, stream data included, where
# a chance match in binary data is negligible.
_PDF_DELIMITED = rb"(?=[\s/<>\[\](){}%]|$)"
_PDF_ACTIVE_NAMES = re.compile(
    rb"/(?:JavaScript|Launch|EmbeddedFiles?|FileAttachment|RichMedia|XFA|SubmitForm|ImportData"
    rb"|GoToR|GoToE)" + _PDF_DELIMITED)
# Short keys (a JavaScript body, an embedded-file stream) would match by
# chance inside binary image data, so they are matched only in object text:
# everything outside stream data, plus the inflated object streams.
_PDF_ACTIVE_KEYS = re.compile(rb"/(?:JS|EF)" + _PDF_DELIMITED)
# Keys that only an object stream dictionary uses (/First is required by readers).
_PDF_OBJSTM_KEYS = re.compile(rb"/(?:ObjStm|First)" + _PDF_DELIMITED)
_PDF_FLATE_ONLY = re.compile(rb"/Filter\s*(?:/FlateDecode|\[\s*/FlateDecode\s*\])" + _PDF_DELIMITED)
_PDF_NAME_ESCAPE = re.compile(rb"#([0-9A-Fa-f]{2})")
_PDF_LEXEME = re.compile(rb"<<|>>|[<(%]|(?<![A-Za-z0-9/#])stream(?=\r\n|\r|\n)")
_PDF_OBJ_KEYWORD = re.compile(rb"(?<![A-Za-z0-9])obj(?![A-Za-z0-9])")
_PDF_STRING_TOKEN = re.compile(rb"[()\\]")
_PDF_EOL = re.compile(rb"\r\n|\r|\n")
_PDF_COMMENT = re.compile(rb"%[^\r\n]*")

# JPEG markers that stand alone (no length field): RST0-RST7 and TEM.
_JPEG_STANDALONE = set(range(0xD0, 0xD8)) | {0x01}
_JPEG_SOS = 0xDA
# Inside entropy-coded data, 0xFF is followed by 0x00 (stuffing) or RSTn;
# any other byte after one or more 0xFF bytes starts the next marker.
_JPEG_NEXT_MARKER = re.compile(rb"\xff+(?=[^\x00\xd0-\xd7\xff])")

# Encoded separators, dots and NUL used to smuggle paths through filenames.
_ENCODED_PATH_TRICK = re.compile(r"%(?:2e|2f|5c|00)", re.IGNORECASE)
_WINDOWS_RESERVED = {"con", "prn", "aux", "nul", *(f"com{n}" for n in range(1, 10)),
                     *(f"lpt{n}" for n in range(1, 10))}
_SAFE_PUNCTUATION = set(" ._-()")


class FileValidationError(ValueError):
    """An upload failed validation. ``code`` and ``message`` are fixed and safe."""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class ValidatedDocument:
    content_type: str
    extension: str
    size_bytes: int
    sha256: str
    filename: str


def _reject(code, message):
    raise FileValidationError(code, message)


def clean_filename(raw_name):
    """Return a safe display filename or raise for path tricks.

    Separators, traversal, NUL/control/bidi characters, encoded separators,
    drive prefixes and reserved device names are rejected outright. Other
    unusual characters are replaced, and the result keeps its extension
    within ``MAX_FILENAME_LENGTH`` characters.
    """
    invalid = ("INVALID_FILENAME", "The file name is not allowed.")
    if not isinstance(raw_name, str) or not raw_name.strip():
        _reject(*invalid)
    name = unicodedata.normalize("NFKC", raw_name).strip()
    if len(name) > 255:
        _reject(*invalid)
    if any(sep in name for sep in ("/", "\\", "..", ":")) or _ENCODED_PATH_TRICK.search(name):
        _reject(*invalid)
    if any(unicodedata.category(ch) in ("Cc", "Cf", "Cs", "Co", "Zl", "Zp") for ch in name):
        _reject(*invalid)
    if name.startswith(".") or name.startswith("~"):
        _reject(*invalid)
    cleaned = "".join(ch if (ch.isalnum() or ch in _SAFE_PUNCTUATION) else "_" for ch in name)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    stem, dot, ext = cleaned.rpartition(".")
    if not dot or not stem.strip(" ._-"):
        _reject(*invalid)
    if stem.split(".")[0].strip().lower() in _WINDOWS_RESERVED:
        _reject(*invalid)
    ext = "." + ext.lower()
    stem = stem[: MAX_FILENAME_LENGTH - len(ext)].rstrip(" .")
    return stem + ext


def _normalise_content_type(declared):
    if not isinstance(declared, str):
        return ""
    return declared.split(";", 1)[0].strip().lower()


def _detect_type(data):
    if data.startswith(_PNG_SIGNATURE):
        return PNG
    if data.startswith(_JPEG_SOI):
        return JPEG
    if _PDF_HEADER.match(data):
        return PDF
    return None


def _has_zip_archive(data):
    # Both a local header and an end-of-central-directory record: a random
    # match of both in compressed image or PDF data is negligible.
    return b"PK\x03\x04" in data and b"PK\x05\x06" in data


_UNSAFE = ("UNSAFE_CONTENT", "The file content is not allowed.")


def _jpeg_end(data):
    """Offset just after the first EOI marker, or ``None`` if the marker
    structure is broken. Walks every segment by its length field and skips
    entropy-coded data after each SOS, so an EOI hidden in data is not taken
    as the end of the image."""
    size = len(data)
    pos = 2  # after SOI
    while True:
        if pos >= size or data[pos] != 0xFF:
            return None
        while pos < size and data[pos] == 0xFF:  # optional fill bytes
            pos += 1
        if pos >= size:
            return None
        marker = data[pos]
        pos += 1
        if marker == 0xD9:
            return pos
        if marker in _JPEG_STANDALONE:
            continue
        if marker in (0x00, 0xD8) or pos + 2 > size:
            return None
        length = int.from_bytes(data[pos:pos + 2], "big")
        if length < 2 or pos + length > size:
            return None
        pos += length
        if marker == _JPEG_SOS:
            following = _JPEG_NEXT_MARKER.search(data, pos)
            if following is None:
                return None
            pos = following.start()


def _pdf_unescape(chunk):
    # Decode #xx escapes so obfuscated names such as /J#61vaScript match.
    return _PDF_NAME_ESCAPE.sub(lambda m: bytes([int(m.group(1), 16)]), chunk)


def _skip_pdf_string(data, pos):
    depth = 1
    while depth:
        token = _PDF_STRING_TOKEN.search(data, pos)
        if token is None:
            _reject(*_UNSAFE)
        pos = token.end()
        if token.group() == b"\\":
            pos += 1
        else:
            depth += 1 if token.group() == b"(" else -1
    return pos


def _split_pdf(data):
    """Split a PDF into object text and streams with a light lexer.

    Returns ``(text_segments, streams)`` where each stream is
    ``(dictionary_bytes, raw_stream_data)``. Literal strings, hex strings and
    comments are skipped so a ``stream`` keyword inside them is not taken as
    the start of stream data. A stream starts only after a top-level
    dictionary and ends at the next ``endstream``.
    """
    text, streams = [], []
    segment_start = pos = 0
    depth = 0
    dict_start = dict_end = -1
    while True:
        lexeme = _PDF_LEXEME.search(data, pos)
        if lexeme is None:
            break
        token = lexeme.group()
        pos = lexeme.end()
        if token == b"<<":
            if depth == 0:
                dict_start = lexeme.start()
            depth += 1
        elif token == b">>":
            depth = max(depth - 1, 0)
            if depth == 0:
                dict_end = pos
        elif token == b"<":
            close = data.find(b">", pos)
            if close < 0:
                _reject(*_UNSAFE)
            pos = close + 1
        elif token == b"(":
            pos = _skip_pdf_string(data, pos)
        elif token == b"%":
            eol = _PDF_EOL.search(data, pos)
            pos = eol.end() if eol else len(data)
        else:  # the stream keyword
            # Stream data may follow only a closed top-level dictionary with
            # nothing but whitespace or comments in between. Each gap is
            # checked at most once and a failed check forgets the dictionary,
            # so repeated stream keywords cannot rescan it (linear time).
            if depth != 0 or dict_start < 0 or dict_end < 0:
                continue
            between = _PDF_COMMENT.sub(b"", data[dict_end:lexeme.start()])
            if between.strip():
                dict_start = dict_end = -1
                continue
            body_start = _PDF_EOL.match(data, pos).end()
            body_end = data.find(b"endstream", body_start)
            if body_end < 0:
                _reject(*_UNSAFE)
            text.append(data[segment_start:lexeme.start()])
            streams.append((data[dict_start:dict_end], data[body_start:body_end]))
            segment_start = pos = body_end + len(b"endstream")
            dict_start = dict_end = -1
    text.append(data[segment_start:])
    return text, streams


def _inflate_object_stream(dictionary, body, budget):
    """Return an object stream's decoded bytes within ``budget`` bytes."""
    filters = re.findall(rb"/Filter" + _PDF_DELIMITED, dictionary)
    if re.search(rb"/(?:DecodeParms|DP|F|FFilter|FDecodeParms)" + _PDF_DELIMITED, dictionary):
        _reject(*_UNSAFE)  # predictors or external data could hide content
    if not filters:
        return body
    if len(filters) != 1 or not _PDF_FLATE_ONLY.search(dictionary):
        _reject(*_UNSAFE)  # only a single FlateDecode filter can be inspected
    inflater = zlib.decompressobj()
    try:
        inflated = inflater.decompress(body, budget + 1)
    except zlib.error:
        _reject(*_UNSAFE)
    if len(inflated) > budget:
        _reject(*_UNSAFE)
    return inflated


def _check_pdf(data):
    if b"%%EOF" not in data[-1024:]:
        _reject(*_UNSAFE)
    if data.count(b"%PDF-") != 1:
        _reject(*_UNSAFE)
    if _PDF_ACTIVE_NAMES.search(_pdf_unescape(data)):
        _reject(*_UNSAFE)
    segments, streams = _split_pdf(data)
    object_text = [_pdf_unescape(segment) for segment in segments]
    for segment in object_text:
        # A stray endstream means the lexer lost track of a stream: fail closed.
        if b"endstream" in segment or _PDF_ACTIVE_KEYS.search(segment):
            _reject(*_UNSAFE)
    object_stream_markers = sum(len(re.findall(rb"/ObjStm" + _PDF_DELIMITED, s)) for s in object_text)
    inspected_markers = 0
    budget = MAX_PDF_OBJECT_STREAM_BYTES
    for dictionary, body in streams:
        dictionary = _pdf_unescape(dictionary)
        if not _PDF_OBJSTM_KEYS.search(dictionary):
            continue
        inspected_markers += len(re.findall(rb"/ObjStm" + _PDF_DELIMITED, dictionary))
        content = _inflate_object_stream(dictionary, body, budget)
        budget -= len(content)
        content = _pdf_unescape(content)
        if _PDF_ACTIVE_NAMES.search(content) or _PDF_ACTIVE_KEYS.search(content):
            _reject(*_UNSAFE)
    # Every object stream named in the file must have been inspected.
    if object_stream_markers != inspected_markers:
        _reject(*_UNSAFE)


def _check_structure(content_type, data):
    lowered = data.lower()
    if any(marker in lowered for marker in _MARKUP_MARKERS) or _has_zip_archive(data):
        _reject(*_UNSAFE)
    if content_type == PNG:
        # IHDR must follow the signature and IEND must be the last chunk.
        if data[12:16] != b"IHDR" or not data.endswith(_PNG_IEND):
            _reject(*_UNSAFE)
        if data.count(_PNG_SIGNATURE) != 1:
            _reject(*_UNSAFE)
    elif content_type == JPEG:
        # The first real EOI must end the file (zero padding aside), so data
        # appended after it is rejected even if it ends with its own EOI.
        end = _jpeg_end(data)
        if end is None or data[end:].strip(b"\x00"):
            _reject(*_UNSAFE)
        if _PDF_HEADER.search(data) or _PNG_SIGNATURE in data:
            _reject(*_UNSAFE)
    elif content_type == PDF:
        _check_pdf(data)


def validate_document_upload(data, declared_content_type, filename):
    """Validate one staff document and return its safe metadata.

    ``data`` must be the complete file bytes. Raises ``FileValidationError``
    for any rejected file; the caller should store nothing in that case.
    """
    if not isinstance(data, (bytes, bytearray)):
        _reject("INVALID_FILE", "A file upload is required.")
    data = bytes(data)
    if not data:
        _reject("EMPTY_FILE", "The file is empty.")
    if len(data) > MAX_DOCUMENT_BYTES:
        _reject("FILE_TOO_LARGE", "The file must be 4 MB or smaller.")
    safe_name = clean_filename(filename)
    content_type = _normalise_content_type(declared_content_type)
    if content_type not in ALLOWED_DOCUMENT_TYPES:
        _reject("UNSUPPORTED_TYPE", "Upload a PDF, JPEG or PNG file.")
    extension = "." + safe_name.rsplit(".", 1)[1]
    if extension not in ALLOWED_DOCUMENT_TYPES[content_type]:
        _reject("TYPE_MISMATCH", "The file type does not match its name.")
    if _detect_type(data) != content_type:
        _reject("TYPE_MISMATCH", "The file content does not match its type.")
    _check_structure(content_type, data)
    return ValidatedDocument(
        content_type=content_type,
        extension=extension,
        size_bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        filename=safe_name,
    )
