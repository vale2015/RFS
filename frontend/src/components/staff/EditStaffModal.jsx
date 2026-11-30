"use client";
import { useCallback, useEffect, useState } from "react";
import StaffDocumentsPanel from "./StaffDocumentsPanel";
import StaffProfileFields from "./StaffProfileFields";
import useModalDialog from "@/hooks/useModalDialog";
import { accessLabel, completionPayload, editPayload, EMPTY_PROFILE, findRole, hasChanges, isManagementRole, PROFILE_TEXT_FIELDS, SENSITIVE_FIELDS, validateCompletion, validateProfile } from "@/lib/staff-profile.mjs";

const REVEAL_SECONDS = 30;
const SENSITIVE_PLACEHOLDER = "Hidden. Leave blank to keep";

function formFrom(detail) {
  const profile = detail.profile || {};
  const form = { ...EMPTY_PROFILE, staff_role_id: detail.staff_role_id ? String(detail.staff_role_id) : "" };
  for (const field of PROFILE_TEXT_FIELDS) if (!SENSITIVE_FIELDS.includes(field) && profile[field] != null) form[field] = String(profile[field]);
  return form;
}

/**
 * Edit a staff member. Sensitive values arrive masked; Management can reveal them through an audited request.
 * Only changed fields are sent, together with the `row_version` from the last load (expected_updated_at).
 * An account with `has_profile === false` instead needs every mandatory field and is saved through `onComplete`
 * (POST complete-profile) with the job role and the same version.
 */
export default function EditStaffModal({ member, roles, onSubmit, onComplete, onClose, documentsApi, canSensitive = false, canDocuments = false }) {
  const [detail, setDetail] = useState(null);
  const [form, setForm] = useState(null);
  const [original, setOriginal] = useState({});
  const [revealed, setRevealed] = useState(false);
  const [revealSeconds, setRevealSeconds] = useState(0);
  const [errors, setErrors] = useState({});
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const dialogRef = useModalDialog(() => { if (!busy) onClose(); });

  const load = useCallback(async () => {
    setError(""); setStale(false); setRevealed(false); setDetail(null); setReview(false); setErrors({});
    try {
      const result = (await documentsApi.detail(member.id)).staff;
      setDetail(result); setForm(formFrom(result)); setOriginal({ ...formFrom(result), staff_role_id: result.staff_role_id ? String(result.staff_role_id) : "" });
    } catch (caught) { setError(caught.message); }
  }, [documentsApi, member.id]);
  useEffect(() => { load(); }, [load]);

  // The revealed values disappear again after a short time or when the dialog closes.
  useEffect(() => {
    if (!revealed) return undefined;
    const timer = setInterval(() => setRevealSeconds((value) => value - 1), 1000);
    return () => clearInterval(timer);
  }, [revealed]);
  useEffect(() => {
    if (revealed && revealSeconds <= 0) {
      setRevealed(false);
      setForm((value) => (value ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SENSITIVE_FIELDS.includes(key) ? "" : item])) : value));
      setOriginal((value) => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SENSITIVE_FIELDS.includes(key) ? "" : item])));
    }
  }, [revealed, revealSeconds]);

  async function reveal() {
    setError("");
    try {
      const result = await documentsApi.revealSensitive(member.id, SENSITIVE_FIELDS);
      const values = Object.fromEntries(Object.entries(result.fields || {}).map(([key, value]) => [key, value == null ? "" : String(value)]));
      setForm((value) => ({ ...value, ...values })); setOriginal((value) => ({ ...value, ...values }));
      setRevealed(true); setRevealSeconds(REVEAL_SECONDS);
    } catch (caught) { setError(caught.message); }
  }

  const completing = detail?.has_profile === false;
  const role = form ? findRole(roles, form.staff_role_id) : null;
  const payload = form && detail ? (completing ? completionPayload(form, detail.row_version) : editPayload(form, original, detail.row_version, revealed)) : {};

  async function submit(event) {
    event.preventDefault();
    if (!form || !detail) return;
    if (!review && completing) {
      if (!canSensitive) { setError("Completing a profile requires Management access to personal data."); return; }
      const found = validateCompletion(form, role);
      setErrors(found);
      if (Object.keys(found).length) { setError("Complete every mandatory field before reviewing."); return; }
      setError(""); setReview(true);
      return;
    }
    if (!review) {
      const changed = Object.keys(payload).filter((key) => key !== "expected_updated_at");
      const found = validateProfile(form, { only: changed });
      if (isManagementRole(role) && form.salary_type !== "fixed") found.salary_type = "Management salary is fixed.";
      if (!form.staff_role_id) found.staff_role_id = "Choose a job role.";
      setErrors(found);
      if (Object.keys(found).length) { setError("Check the highlighted fields."); return; }
      if (!hasChanges(payload)) { setError("No changes to save."); return; }
      setError(""); setReview(true);
      return;
    }
    if (busy) return;
    // Never send only expected_updated_at: re-check for changes at Confirm (e.g. after a reload).
    if (!completing && !hasChanges(payload)) { setReview(false); setError("No changes to save."); return; }
    setBusy(true); setError("");
    try { await (completing ? onComplete(payload) : onSubmit(payload)); }
    catch (caught) {
      // Only a stale version asks for a reload; any other conflict shows its own message and keeps the form.
      setError(caught.message);
      if (caught.code === "STALE_STAFF_EDIT") setStale(true);
      if (caught.fields && Object.keys(caught.fields).length) { setErrors(caught.fields); setReview(false); }
    } finally { setBusy(false); }
  }

  const changedNames = Object.keys(payload).filter((key) => key !== "expected_updated_at");
  return <div className="staff-modal-backdrop"><section ref={dialogRef} className="staff-modal staff-modal-wide" role="dialog" aria-modal="true" aria-labelledby="staff-edit-title">
    <h2 id="staff-edit-title">{review ? (completing ? `Review profile for ${member.full_name}` : `Review changes for ${member.full_name}`) : completing ? `Complete profile for ${member.full_name}` : `Edit ${member.full_name}`}</h2>
    {!form && !error && <p role="status">Loading staff details…</p>}
    {form && <form onSubmit={submit} noValidate>
      {review && completing ? <div className="staff-review">
        <p><strong>Profile will be created</strong> with every mandatory field for {form.given_name} {form.family_name}.</p>
        <p><strong>Job role:</strong> {role?.role_name} (system access {accessLabel(role?.access_level)})</p>
        <p><strong>Start date:</strong> {form.start_date}</p>
        <p>Sensitive values are not shown in this review.</p>
      </div> : review ? <div className="staff-review">
        <p><strong>Fields to change:</strong> {changedNames.map((name) => name.replaceAll("_", " ")).join(", ")}</p>
        {"staff_role_id" in payload && <p><strong>Job role:</strong> {member.staff_role_name || "Not assigned"} → {role?.role_name} (system access {accessLabel(role?.access_level)})</p>}
        <p>Sensitive values are not shown in this review.</p>
      </div> : <>
        {completing && <p className="staff-pending" role="status"><strong>No staff profile yet.</strong> Enter every mandatory field to complete it. The account is not blocked meanwhile.</p>}
        {completing && !canSensitive && <p role="alert">Completing a profile requires Management access to personal data.</p>}
        {canSensitive && !completing && <div className="staff-reveal">
          <p>Sensitive details are hidden. Revealing them is recorded in the audit log.</p>
          {revealed ? <p role="status">Revealed for {Math.max(revealSeconds, 0)} seconds. <button type="button" onClick={() => setRevealSeconds(0)}>Hide details</button></p>
            : <button type="button" onClick={reveal}>Reveal sensitive details</button>}
          {detail?.profile?.passport_number && !revealed && <p>Passport on file: <strong>{detail.profile.passport_number}</strong></p>}
        </div>}
        <StaffProfileFields idPrefix="edit" form={form} setForm={setForm} errors={errors} roles={roles} canSensitive={canSensitive} sensitivePlaceholder={revealed || completing ? "" : SENSITIVE_PLACEHOLDER} />
        <fieldset className="staff-fieldset"><legend>Documents</legend>
          <StaffDocumentsPanel userId={member.id} canManage={canDocuments} accountStatus={detail?.status || member.status} documentsApi={documentsApi} />
        </fieldset>
      </>}
      {error && <p role="alert">{error}</p>}
      {stale && <p><button type="button" onClick={load}>Reload latest details</button></p>}
      <div className="staff-modal-actions"><button type="button" disabled={busy} onClick={review ? () => setReview(false) : () => onClose()}>{review ? "Back" : "Cancel"}</button><button disabled={busy || stale}>{busy ? "Saving…" : review ? (completing ? "Confirm profile" : "Confirm changes") : completing ? "Review profile" : "Review changes"}</button></div>
    </form>}
    {!form && error && <><p role="alert">{error}</p><div className="staff-modal-actions"><button type="button" onClick={() => onClose()}>Close</button></div></>}
  </section></div>;
}
