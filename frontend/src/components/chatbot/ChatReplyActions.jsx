"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import DocumentViewer from "@/components/staff/DocumentViewer";
import { payslipsApi as defaultApi, saveBlob } from "@/lib/payroll-api";
import { PAY_DEMO_NOTICE, isPayReply, safeActions } from "@/lib/chatbot-actions.mjs";

const monthName = (value) => new Date(`${value}-01T12:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

/**
 * #85 P3: renders the allowlisted actions of one assistant reply. Unknown or unpermitted actions are dropped by
 * safeActions and never become a link or button. Payslip PDFs reuse the #87 viewer and the Payslips download; pay
 * replies always carry the demonstration notice.
 */
export default function ChatReplyActions({ reply, user, onNavigate, api = defaultApi, save = saveBlob }) {
  const actions = safeActions(reply?.actions, user);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [viewing, setViewing] = useState(null);
  const opener = useRef(null);
  const release = useCallback((current) => { if (current?.src) URL.revokeObjectURL(current.src); }, []);
  useEffect(() => () => release(viewing), [viewing, release]);

  const keyOf = (action) => `${action.userId ?? "me"}:${action.month}`;
  async function load(action) {
    const blob = await api.view(action.userId, action.month, action.source);
    return { action, src: URL.createObjectURL(blob) };
  }
  const fail = (caught) => setError(caught?.status === 409 ? `${caught.message} Ask Management to record a pay rate.` : caught?.message || "The payslip could not be opened.");
  async function view(action, event) {
    opener.current = event?.currentTarget || null;
    setBusy(keyOf(action)); setError("");
    try { setViewing(await load(action)); } catch (caught) { fail(caught); } finally { setBusy(""); }
  }
  async function download(action) {
    setBusy(keyOf(action)); setError("");
    try { save(await api.download(action.userId, action.month, action.source), `payslip-${action.month}.pdf`); }
    catch (caught) { fail(caught); } finally { setBusy(""); }
  }
  function closeViewer() { setViewing(null); const node = opener.current; if (node?.isConnected) setTimeout(() => node.focus(), 0); }
  async function retryView() {
    const { action } = viewing;
    try { setViewing(await load(action)); } catch (caught) { closeViewer(); fail(caught); }
  }

  const pay = isPayReply({ ...reply, actions });
  const textHasNotice = typeof reply?.text === "string" && reply.text.includes(PAY_DEMO_NOTICE);
  if (!actions.length && !(pay && !textHasNotice)) return null;
  return <div className="manager-chat-actions">
    {pay && !textHasNotice && <p className="manager-chat-notice" role="note"><strong>Demonstration only.</strong> {PAY_DEMO_NOTICE}</p>}
    {actions.length > 0 && <ul aria-label="Reply actions">
      {actions.map((action) => action.kind === "link"
        ? <li key={action.href}><Link className="manager-chat-action" href={action.href} onClick={onNavigate}>{action.label}</Link></li>
        : <li key={keyOf(action)} className="manager-chat-action-group">
          <button type="button" className="manager-chat-action" disabled={Boolean(busy)} onClick={(event) => view(action, event)} aria-label={`View payslip PDF for ${monthName(action.month)}`}>View payslip</button>
          <button type="button" className="manager-chat-action" disabled={Boolean(busy)} onClick={() => download(action)} aria-label={`Download payslip PDF for ${monthName(action.month)}`}>Download PDF</button>
          {busy === keyOf(action) && <small role="status">Preparing PDF…</small>}
        </li>)}
    </ul>}
    {error && <p role="alert" className="manager-chat-error">{error}</p>}
    {viewing && <DocumentViewer key={viewing.src} title={`Payslip for ${monthName(viewing.action.month)}`} kind="pdf" src={viewing.src} onClose={closeViewer} onRetry={retryView} />}
  </div>;
}
