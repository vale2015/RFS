"use client";
import { useEffect, useRef, useState } from "react";
import useSession from "@/hooks/useSession";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { ownDocumentsApi } from "@/lib/payroll-api";
import { staffDocumentsApi } from "@/hooks/useStaff";
import { ALL_DOCUMENTS } from "@/lib/staff-profile.mjs";
import StaffPicker from "./StaffPicker";
import DocumentViewer from "./DocumentViewer";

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
  const [viewing, setViewing] = useState(null);
  const opener = useRef(null);
  const api = isManager && selected ? managerApi : ownApi;
  const targetId = isManager && selected ? Number(selected) : null;

  // #91: the chatbot links here with ?staff=<id> so Management lands on that person; the backend still checks access.
  useEffect(() => {
    if (!isManager) return;
    const id = new URLSearchParams(window.location.search).get("staff");
    if (/^[1-9]\d{0,8}$/.test(id || "")) setSelected(id);
  }, [isManager]);

  useEffect(() => {
    let active = true;
    setLoading(true); setError(""); setRowError({}); setDocuments([]); setViewing(null);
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

  // #87: the same own or Management route as Download, asking for an inline link (never saved to disk).
  async function view(doc, event) {
    opener.current = event?.currentTarget || null;
    setBusy(doc.id); setRowError((value) => ({ ...value, [doc.id]: "" }));
    try {
      const result = await api.signedUrl(targetId, doc.id, "view");
      setViewing({ doc, src: result.url });
    } catch (caught) { setRowError((value) => ({ ...value, [doc.id]: caught.message })); } finally { setBusy(""); }
  }
  function closeViewer() { setViewing(null); const node = opener.current; if (node?.isConnected) setTimeout(() => node.focus(), 0); }
  const retryView = async () => {
    const { doc } = viewing;
    try { const result = await api.signedUrl(targetId, doc.id, "view"); setViewing({ doc, src: result.url }); }
    catch (caught) { closeViewer(); setRowError((value) => ({ ...value, [doc.id]: caught.message })); }
  };

  return <section className="settings-page rfs-forecast-page staff-pay-page" aria-labelledby="personal-documents-title">
    <header className="rfs-forecast-header"><div>
      <p className="rfs-forecast-kicker">Account / Personal Documents</p>
      <h1 id="personal-documents-title">Personal Documents</h1>
      <p>{isManager && selected ? "Documents stored for the chosen staff member." : "Your stored documents. View and Download use a secure link that expires after 60 seconds."}</p>
    </div></header>
    {isManager && <StaffPicker id="documents-staff" value={selected} onChange={setSelected} />}
    <div aria-live="polite">{loading && <p role="status">Loading documents…</p>}</div>
    {error && <p role="alert" className="staff-field-error">{error}</p>}
    {!loading && !error && documents.length === 0 && <p role="status">No documents are stored yet.</p>}
    {documents.length > 0 && <ul className="staff-document-list" aria-label="Stored documents">
      {documents.map((doc) => <li key={doc.id} className="staff-document-row">
        <div><strong>{label(doc.doc_type)}</strong><small>{date(doc.uploaded_at)} · {size(doc.size_bytes)}</small></div>
        <div className="staff-document-actions">
          <button type="button" onClick={(event) => view(doc, event)} disabled={Boolean(busy)} aria-label={`View ${label(doc.doc_type)}`}>View</button>
          <button type="button" onClick={() => download(doc)} disabled={Boolean(busy)} aria-label={`Download ${label(doc.doc_type)}`}>Download</button>
        </div>
        {busy === doc.id && <p role="status">Preparing secure link…</p>}
        {rowError[doc.id] && <p role="alert" className="staff-field-error">{rowError[doc.id]}</p>}
      </li>)}
    </ul>}
    {viewing && <DocumentViewer key={viewing.src} title={label(viewing.doc.doc_type)} kind={viewing.doc.content_type?.startsWith("image/") ? "image" : "pdf"} src={viewing.src} onClose={closeViewer} onRetry={retryView} />}
  </section>;
}
