"use client";
import { useRef } from "react";
import useModalDialog from "@/hooks/useModalDialog";

export default function ActivationLinkDialog({ result, onClose }) {
  const closeRef = useRef(null);
  const dialogRef = useModalDialog(onClose, { initialFocusRef: closeRef });
  const link = result.activation_link || result.reset_link;
  return <div className="staff-modal-backdrop"><section ref={dialogRef} className="staff-modal" role="dialog" aria-modal="true" aria-labelledby="link-title">
    <h2 id="link-title">Secure link created</h2>
    <p>This link is displayed only once. Copy it now.</p>
    <label>Activation or reset link<textarea readOnly value={link} /></label>
    <button type="button" onClick={() => navigator.clipboard.writeText(link)}>Copy link</button>
    <p>Expires: {new Date(result.expires_at).toLocaleString("en-GB")}</p>
    <button ref={closeRef} type="button" onClick={onClose}>Close</button>
  </section></div>;
}
