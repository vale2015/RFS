"""Server-only client for the private ``staff-documents`` bucket (#81 P2).

The backend alone holds the storage service credential, read from the
environment (``SUPABASE_URL`` and ``SUPABASE_SERVICE_ROLE_KEY``); the browser
never receives it. Signed download URLs expire after 60 seconds and force an
attachment download. This module never logs, and its errors never contain,
the credential, a signed URL, a storage response body or a file's content.

The HTTP session is injectable so tests use a fake and never reach a real
bucket. Upload, sign and delete are the only operations offered.
"""

import os
import re
import uuid
from urllib.parse import quote, urlsplit

import requests

STAFF_DOCUMENTS_BUCKET = "staff-documents"
SIGNED_URL_TTL_SECONDS = 60
REQUEST_TIMEOUT_SECONDS = (5, 30)
ENV_STORAGE_URL = "SUPABASE_URL"
ENV_SERVICE_KEY = "SUPABASE_SERVICE_ROLE_KEY"

_STORAGE_KEY = re.compile(
    r"documents/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_DOWNLOAD_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,79}")
_SIGNED_TOKEN = re.compile(r"[A-Za-z0-9._~-]+")
_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


class DocumentStorageError(RuntimeError):
    """Storage failed. ``code`` and the message are fixed and safe to return."""

    def __init__(self, code="STORAGE_UNAVAILABLE", message="Document storage is unavailable."):
        super().__init__(message)
        self.code = code
        self.message = message


class DocumentStorageNotConfigured(DocumentStorageError):
    def __init__(self):
        super().__init__("STORAGE_NOT_CONFIGURED", "Document storage is not configured.")


def new_storage_key():
    """A fresh object key holding no name or personal data."""
    return f"documents/{uuid.uuid4()}"


def _checked_key(storage_key):
    if not isinstance(storage_key, str) or not _STORAGE_KEY.fullmatch(storage_key):
        raise DocumentStorageError("INVALID_STORAGE_KEY", "The document reference is invalid.")
    return storage_key


def _checked_base_url(base_url):
    try:
        parts = urlsplit(str(base_url or "").strip())
        host = parts.hostname
    except ValueError:
        raise DocumentStorageNotConfigured() from None
    secure = parts.scheme == "https" or (parts.scheme == "http" and host in _LOCAL_HOSTS)
    if (not secure or not host or parts.username or parts.password or parts.query
            or parts.fragment or parts.path not in ("", "/")):
        raise DocumentStorageNotConfigured()
    return f"{parts.scheme}://{parts.netloc}"


class DocumentStorageClient:
    """Minimal Supabase Storage REST client for one private bucket."""

    def __init__(self, base_url, service_key, *, bucket=STAFF_DOCUMENTS_BUCKET,
                 session=None, timeout=REQUEST_TIMEOUT_SECONDS):
        if not isinstance(service_key, str) or len(service_key.strip()) < 20:
            raise DocumentStorageNotConfigured()
        self._base = _checked_base_url(base_url)
        self._service_key = service_key.strip()
        self._bucket = bucket
        self._session = session or requests.Session()
        self._timeout = timeout

    def __repr__(self):
        return f"DocumentStorageClient(bucket={self._bucket!r}, credential=<hidden>)"

    def _headers(self, content_type=None):
        headers = {"Authorization": f"Bearer {self._service_key}", "apikey": self._service_key}
        if content_type:
            headers["Content-Type"] = content_type
        return headers

    def _request(self, method, path, **kwargs):
        try:
            response = self._session.request(
                method, f"{self._base}/storage/v1/{path}", timeout=self._timeout,
                allow_redirects=False, **kwargs)
        except requests.RequestException:
            # The exception text can contain the URL; drop it entirely.
            raise DocumentStorageError() from None
        if response.status_code in (400, 404) and method == "POST" and "sign/" in path:
            raise DocumentStorageError("DOCUMENT_NOT_FOUND", "The document is not available.")
        if response.status_code == 409:
            raise DocumentStorageError("STORAGE_CONFLICT", "The document already exists.")
        if not 200 <= response.status_code < 300:
            raise DocumentStorageError()
        return response

    def upload(self, storage_key, data, content_type):
        """Store validated bytes under a new key; never overwrites an object."""
        key = _checked_key(storage_key)
        self._request("POST", f"object/{self._bucket}/{key}", data=bytes(data),
                      headers={**self._headers(content_type), "x-upsert": "false",
                               "Cache-Control": "no-store"})

    def create_signed_url(self, storage_key, download_name="document", inline=False):
        """Return a 60-second URL: attachment-only by default, inline (#87) when asked.

        The caller must audit the issue and return the URL only to the
        requesting user; it must never be logged or stored.
        """
        key = _checked_key(storage_key)
        name = download_name if isinstance(download_name, str) and _DOWNLOAD_NAME.fullmatch(download_name) else "document"
        response = self._request("POST", f"object/sign/{self._bucket}/{key}",
                                 json={"expiresIn": SIGNED_URL_TTL_SECONDS},
                                 headers=self._headers("application/json"))
        try:
            signed = response.json().get("signedURL")
        except (ValueError, AttributeError):
            raise DocumentStorageError() from None
        prefix = f"/object/sign/{self._bucket}/{key}?token="
        if not isinstance(signed, str) or not signed.startswith(prefix) \
                or not _SIGNED_TOKEN.fullmatch(signed[len(prefix):]):
            raise DocumentStorageError()
        url = f"{self._base}/storage/v1{signed}"
        if not inline:  # the download parameter is what forces an attachment
            url += f"&download={quote(name, safe='')}"
        return {
            "url": url,
            "expires_in": SIGNED_URL_TTL_SECONDS,
        }

    def delete(self, storage_keys):
        """Remove objects (compensating clean-up and retention purge)."""
        keys = [_checked_key(key) for key in storage_keys]
        if not keys:
            return
        self._request("DELETE", f"object/{self._bucket}", json={"prefixes": keys},
                      headers=self._headers("application/json"))


def storage_client_from_env(environ=None, session=None):
    """Build the client from the server environment, failing closed."""
    environ = os.environ if environ is None else environ
    return DocumentStorageClient(environ.get(ENV_STORAGE_URL), environ.get(ENV_SERVICE_KEY),
                                 session=session)
