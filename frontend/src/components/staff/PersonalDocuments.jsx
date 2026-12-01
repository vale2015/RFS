"use client";
import { useEffect, useState } from "react";
import useSession from "@/hooks/useSession";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { ownDocumentsApi } from "@/lib/payroll-api";
import { staffDocumentsApi } from "@/hooks/useStaff";
import { ALL_DOCUMENTS } from "@/lib/staff-profile.mjs";
import StaffPicker from "./StaffPicker";

const label = (type) => ALL_DOCUMENTS.find((doc) => doc.type === type)?.label || type;
const size = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round((bytes || 0) / 1024))} KB`);
const date = (value) => (value ? new Date(value).toLocaleDateString("en-GB") : "");

export default function PersonalDocuments({ ownApi = ownDocumentsApi, managerApi = staffDocumentsApi }) {
  const { user } = useSession();
  const isManager = hasPermission(user, PERMISSIONS.MANAGE_STAFF_DOCUMENTS);
  const [selected, setSelected] = useState("");
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [rowError, setRowError] = useState({});
  const api = isManager && selected ? managerApi : ownApi;
  const targetId = isManager && selected ? Number(selected) : null;

  useEffect(() => {
    let active = true;
    setLoading(true); setError(""); setRowError({}); setDocuments([]);
    api.list(targetId)
      // Superseded rows are history; only the stored document can be downloaded.
      .then((result) => { if (active) setDocuments((result.documents || []).filter((item) => item.state !== "superseded")); })
      .catch((caught) => { if (active) { setDocuments([]); setError(caught.message); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, targetId]);

  async function download(doc) {
    setBusy(doc.id); setRowError((value) => ({ ...value, [doc.id]: "" }));
    try {
      const result = await api.signedUrl(targetId, doc.id);
      const link = window.document.createElement("a");
      link.href = result.url; link.rel = "noopener noreferrer"; link.download = "";
      window.document.body.appendChild(link); link.click(); link.remove();
    } catch (caught) { setRowError((value) => ({ ...value, [doc.id]: caught.message })); } finally { setBusy(""); }
  }

  return <section className="settings-page rfs-forecast-page" aria-labelledby="personal-documents-title">
    <header className="rfs-forecast-header"><div>
      <p className="rfs-forecast-kicker">Account / Personal Documents</p>
      <h1 id="personal-documents-title">Personal Documents</h1>
      <p>{isManager && selected ? "Documents stored for the chosen staff member." : "Your stored documents. Downloads use a secure link that expires after 60 seconds."}</p>
    </div></header>
    {isManager && <StaffPicker id="documents-staff" value={selected} onChange={setSelected} />}
    <div aria-live="polite">{loading && <p role="status">Loading documents…</p>}</div>
    {error && <p role="alert" className="staff-field-error">{error}</p>}
    {!loading && !error && documents.length === 0 && <p role="status">No documents are stored yet.</p>}
    {documents.length > 0 && <ul className="staff-document-list" aria-label="Stored documents">
      {documents.map((doc) => <li key={doc.id} className="staff-document-row">
        <div><strong>{label(doc.doc_type)}</strong><small>{date(doc.uploaded_at)} · {size(doc.size_bytes)}</small></div>
        <div className="staff-document-actions">
          <button type="button" onClick={() => download(doc)} disabled={Boolean(busy)} aria-label={`Download ${label(doc.doc_type)}`}>Download</button>
        </div>
        {busy === doc.id && <p role="status">Preparing secure link…</p>}
        {rowError[doc.id] && <p role="alert" className="staff-field-error">{rowError[doc.id]}</p>}
      </li>)}
    </ul>}
  </section>;
}
