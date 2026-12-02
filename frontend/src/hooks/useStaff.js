"use client";
import { useCallback, useEffect, useState } from "react";
import { API_BASE } from "@/lib/api";

async function parse(response) {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.error;
    const error = new Error((typeof detail === "string" ? detail : detail?.message) || "Staff request failed.");
    error.status = response.status;
    error.code = detail?.code;
    error.fields = detail?.fields || {};
    throw error;
  }
  return data;
}

function api(path, options) {
  return fetch(`${API_BASE}/staff${path}`, { cache: "no-store", ...options, headers: { "Content-Type": "application/json", ...(options?.headers || {}) } }).then(parse);
}

const json = (method, body) => ({ method, body: body ? JSON.stringify(body) : undefined });

// Document and detail calls are stateless helpers so one hook instance can serve every staff dialog.
export const staffDocumentsApi = {
  detail: (id) => api(`/${id}`),
  list: (id) => api(`/${id}/documents`),
  // Multipart: the browser sets the boundary, so no JSON content type is sent.
  upload: (id, docType, file, supersedes) => {
    const body = new FormData();
    body.append("doc_type", docType);
    body.append("file", file);
    if (supersedes) body.append("supersedes", supersedes);
    return fetch(`${API_BASE}/staff/${id}/documents`, { method: "POST", body, cache: "no-store" }).then(parse);
  },
  // `mode` "view" (#87) asks for an inline link; omitted keeps the attachment download.
  signedUrl: (id, documentId, mode) => api(`/${id}/documents/${documentId}/signed-url`, json("POST", mode ? { mode } : undefined)),
  revealSensitive: (id, fields) => api(`/${id}/sensitive-view`, json("POST", { fields })),
};

export default function useStaff(filters = {}) {
  const { search = "", status = "", role = "", staff_role_id = "" } = filters;
  const [staff, setStaff] = useState([]);
  const [roles, setRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    const query = new URLSearchParams(Object.entries({ search, status, role, staff_role_id }).filter(([, v]) => v));
    Promise.all([api(`/?${query}`), api("/roles")])
      .then(([a, b]) => { setStaff(a.staff || []); setRoles(b.roles || []); setError(""); })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [search, status, role, staff_role_id, version]);
  const mutate = async (path, method, body) => {
    const result = await api(path, json(method, body));
    refresh();
    return result;
  };
  return {
    staff, roles, loading, error, refresh,
    register: (v) => mutate("/registrations", "POST", v),
    update: (id, v) => mutate(`/${id}`, "PATCH", v),
    completeProfile: (id, v) => mutate(`/${id}/complete-profile`, "POST", v),
    status: (id, v) => mutate(`/${id}/status`, "PATCH", { status: v }),
    reset: (id) => mutate(`/${id}/password-reset`, "POST"),
    documents: staffDocumentsApi,
  };
}
