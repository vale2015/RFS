"use client";
import { useRef, useState } from "react";
import useModalDialog from "@/hooks/useModalDialog";

/**
 * In-app viewer (#87) for one PDF or image, shown in an accessible modal dialog: labelled, focus trapped,
 * Escape closes and focus returns to the control that opened it.
 * `kind` is "pdf" or "image"; `src` is a short-lived signed link or a blob: URL. Many browsers, especially on
 * phones, cannot embed a PDF, so "Open in new tab" is always offered. A failed image offers Retry.
 */
export default function DocumentViewer({ title, kind, src, onClose, onRetry }) {
  const closeRef = useRef(null);
  const dialogRef = useModalDialog(onClose, { initialFocusRef: closeRef, nested: true });
  const [failed, setFailed] = useState(false);
  return <div className="staff-modal-backdrop"><section ref={dialogRef} className="staff-modal staff-viewer" role="dialog" aria-modal="true" aria-labelledby="document-viewer-title">
    <header className="staff-viewer-header">
      <h2 id="document-viewer-title">{title}</h2>
      <div className="staff-document-actions">
        <a className="staff-link-button" href={src} target="_blank" rel="noopener noreferrer">Open in new tab</a>
        <button ref={closeRef} type="button" onClick={onClose}>Close</button>
      </div>
    </header>
    {failed
      ? <div role="alert" className="staff-field-error">This file could not be shown. The secure link may have expired.
        {onRetry && <> <button type="button" onClick={onRetry}>Try again</button></>}</div>
      : kind === "image"
        // eslint-disable-next-line @next/next/no-img-element
        ? <img className="staff-viewer-image" src={src} alt={title} onError={() => setFailed(true)} />
        : <iframe className="staff-viewer-frame" src={src} title={title} />}
    {kind !== "image" && <p className="staff-viewer-hint"><small>If the document does not appear, use Open in new tab.</small></p>}
  </section></div>;
}
