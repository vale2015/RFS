"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import DocumentViewer from "./DocumentViewer";
import { ALL_DOCUMENTS, CONTRACT_DOCUMENT, DOCUMENT_ACCEPT, REQUIRED_DOCUMENTS, validateDocumentFile } from "@/lib/staff-profile.mjs";

const size = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const date = (value) => (value ? new Date(value).toLocaleDateString("en-GB") : "");

/**
 * Reusable document panel (Management only).
 * - With `userId`: lists stored documents, uploads or replaces one file per type and downloads through a
 *   60-second signed URL. `documentsApi` supplies list, upload and signedUrl.
 * - Without `userId` (registration form): collects one chosen file per type in `files` via `onFilesChange`.
 * - `allowDownload={false}` hides View and Download (the chat draft holds pending files that have no download until the account exists).
 * It renders nothing for a user without the manage_staff_documents permission.
 */
export default function StaffDocumentsPanel({ userId = null, canManage = false, accountStatus = "", documentsApi, files = {}, onFilesChange, onActivated, errors = {}, allowDownload = true }) {
  const live = userId != null;
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(live);
  const [error, setError] = useState("");
  const [busyType, setBusyType] = useState("");
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState(accountStatus);
  const [rowErrors, setRowErrors] = useState({});
  const [viewing, setViewing] = useState(null);
  const opener = useRef(null);

  const load = useCallback(async () => {
    try {
      const result = await documentsApi.list(userId);
      setDocuments(result.documents || []);
      setError("");
    } catch (caught) { setError(caught.message); } finally { setLoading(false); }
  }, [documentsApi, userId]);

  useEffect(() => { if (live && canManage) load(); }, [live, canManage, load]);
  useEffect(() => setStatus(accountStatus), [accountStatus]);

  if (!canManage) return null;

  const current = (type) => documents.find((doc) => doc.doc_type === type && doc.state === "stored");

  async function choose(type, file) {
    const problem = file ? validateDocumentFile(file) : "";
    setRowErrors((value) => ({ ...value, [type]: problem }));
    if (!file || problem) return;
    if (!live) { onFilesChange?.({ ...files, [type]: file }); return; }
    if (busyType) return;
    setBusyType(type);
    setNotice("");
    try {
      const result = await documentsApi.upload(userId, type, file, current(type)?.id);
      await load();
      if (result.account_activated) { setStatus("active"); setNotice("All required documents are stored. The account is now active."); onActivated?.(); }
      else setNotice("Document uploaded.");
    } catch (caught) { setRowErrors((value) => ({ ...value, [type]: caught.message })); } finally { setBusyType(""); }
  }

  async function download(document) {
    setBusyType(document.doc_type);
    try {
      const result = await documentsApi.signedUrl(userId, document.id);
      const link = window.document.createElement("a");
      link.href = result.url; link.rel = "noopener noreferrer"; link.download = "";
      window.document.body.appendChild(link); link.click(); link.remove();
    } catch (caught) { setRowErrors((value) => ({ ...value, [document.doc_type]: caught.message })); } finally { setBusyType(""); }
  }

  // #87: inline view through the same Management route as Download.
  async function view(document, event) {
    opener.current = event?.currentTarget || null;
    setBusyType(document.doc_type);
    setRowErrors((value) => ({ ...value, [document.doc_type]: "" }));
    try {
      const result = await documentsApi.signedUrl(userId, document.id, "view");
      setViewing({ document, src: result.url });
    } catch (caught) { setRowErrors((value) => ({ ...value, [document.doc_type]: caught.message })); } finally { setBusyType(""); }
  }
  function closeViewer() { setViewing(null); const node = opener.current; if (node?.isConnected) setTimeout(() => node.focus(), 0); }
  async function retryView() {
    const { document } = viewing;
    try { const result = await documentsApi.signedUrl(userId, document.id, "view"); setViewing({ document, src: result.url }); }
    catch (caught) { closeViewer(); setRowErrors((value) => ({ ...value, [document.doc_type]: caught.message })); }
  }

  const missingRequired = REQUIRED_DOCUMENTS.filter((doc) => (live ? !current(doc.type) : !files[doc.type]));
  return <section className="staff-documents" aria-labelledby={`staff-docs-${userId ?? "new"}`}>
    <h3 id={`staff-docs-${userId ?? "new"}`}>Documents</h3>
    {status === "invited" && <p className="staff-pending" role="status"><strong>Pending account.</strong> It stays invited and cannot sign in until the passport, right to work, tax document and CV are uploaded.</p>}
    <p>Upload PDF, JPEG or PNG files up to 4 MB. Passport, right to work, tax document and CV are required to finish registration. The signed contract may follow later.</p>
    {live && loading && <p role="status">Loading documents…</p>}
    {error && <p role="alert">{error}</p>}
    <div aria-live="polite">{notice && <p className="staff-notice">{notice}</p>}</div>
    <ul className="staff-document-list">
      {ALL_DOCUMENTS.map((doc) => {
        const stored = live ? current(doc.type) : null;
        const chosen = !live ? files[doc.type] : null;
        const required = doc !== CONTRACT_DOCUMENT;
        const state = stored ? "Uploaded" : chosen ? "Ready to upload" : required ? "Required" : "Outstanding";
        const message = rowErrors[doc.type] || errors[doc.type];
        const inputId = `staff-doc-${userId ?? "new"}-${doc.type}`;
        return <li key={doc.type} className="staff-document-row">
          <div><strong>{doc.label}</strong><span className={`staff-doc-state doc-${stored || chosen ? "ok" : required ? "missing" : "outstanding"}`}>{state}</span>
            {stored && <small>{date(stored.uploaded_at)} · {size(stored.size_bytes)}</small>}
            {chosen && <small>{chosen.name} · {size(chosen.size)}</small>}</div>
          <div className="staff-document-actions">
            <label className="staff-file-label" htmlFor={inputId}><span>{stored ? `Replace ${doc.label}` : `Upload ${doc.label}`}</span>
              <input id={inputId} type="file" accept={DOCUMENT_ACCEPT} disabled={Boolean(busyType)} aria-invalid={Boolean(message)} aria-describedby={message ? `${inputId}-error` : undefined}
                onChange={(event) => { choose(doc.type, event.target.files?.[0]); event.target.value = ""; }} /></label>
            {stored && allowDownload && <button type="button" onClick={(event) => view(stored, event)} disabled={Boolean(busyType)} aria-label={`View ${doc.label}`}>View</button>}
            {stored && allowDownload && <button type="button" onClick={() => download(stored)} disabled={Boolean(busyType)} aria-label={`Download ${doc.label}`}>Download</button>}
          </div>
          {busyType === doc.type && <p role="status">Working…</p>}
          {message && <p id={`${inputId}-error`} role="alert" className="staff-field-error">{message}</p>}
        </li>;
      })}
    </ul>
    {viewing && <DocumentViewer key={viewing.src} title={ALL_DOCUMENTS.find((item) => item.type === viewing.document.doc_type)?.label || "Document"} kind={viewing.document.content_type?.startsWith("image/") ? "image" : "pdf"} src={viewing.src} onClose={closeViewer} onRetry={retryView} />}
    {missingRequired.length > 0 && <p className="staff-doc-summary">Still needed: {missingRequired.map((doc) => doc.label).join(", ")}.</p>}
  </section>;
}
