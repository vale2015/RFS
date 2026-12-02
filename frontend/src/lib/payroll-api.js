import { API_BASE } from "@/lib/api";

async function parse(response) {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.error;
    const error = new Error((typeof detail === "string" ? detail : detail?.message) || "The request failed.");
    error.status = response.status;
    error.code = detail?.code;
    error.fields = detail?.fields || {};
    throw error;
  }
  return data;
}

const get = (path) => fetch(`${API_BASE}${path}`, { cache: "no-store" }).then(parse);
const post = (path, body) => fetch(`${API_BASE}${path}`, {
  method: "POST", cache: "no-store",
  ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
}).then(parse);

// Own-data routes never send a user id; the server takes it from the session.
export const ownDocumentsApi = {
  list: () => get("/me/documents"),
  // `mode` "view" (#87) asks for an inline link; omitted keeps the attachment download.
  signedUrl: (_userId, documentId, mode) => post(`/me/documents/${documentId}/signed-url`, mode ? { mode } : undefined),
};

export const payslipsApi = {
  list: (userId) => get(userId == null ? "/me/payslips" : `/staff/${userId}/payslips`),
  pdfPath: (userId, month) => (userId == null ? `/me/payslips/${month}.pdf` : `/staff/${userId}/payslips/${month}.pdf`),
  // `source` "chat" (#85, Management route only) tags the audit row of a payslip opened from the chatbot.
  async download(userId, month, source) {
    const response = await fetch(`${API_BASE}${this.pdfPath(userId, month)}${source === "chat" && userId != null ? "?source=chat" : ""}`, { cache: "no-store" });
    if (!response.ok) await parse(response);
    return response.blob();
  },
  // #87: the same route with ?inline=1 returns the PDF for in-app viewing.
  async view(userId, month, source) {
    const response = await fetch(`${API_BASE}${this.pdfPath(userId, month)}?inline=1${source === "chat" && userId != null ? "&source=chat" : ""}`, { cache: "no-store" });
    if (!response.ok) await parse(response);
    return response.blob();
  },
};

export const staffPickerApi = { list: () => get("/staff/") };
export const shiftsApi = { overview: (from, to) => get(`/staff/shifts?${new URLSearchParams({ from, to })}`) };

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = filename; link.rel = "noopener noreferrer";
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
