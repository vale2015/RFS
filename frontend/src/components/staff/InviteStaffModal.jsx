"use client";
import { useState } from "react";
import useModalDialog from "@/hooks/useModalDialog";
import StaffDocumentsPanel from "./StaffDocumentsPanel";
import StaffProfileFields from "./StaffProfileFields";
import { accessLabel, EMPTY_PROFILE, findRole, groupRoles, maskedPassport, missingRequiredDocuments, REQUIRED_DOCUMENTS, registrationPayload, validateRegistration } from "@/lib/staff-profile.mjs";

const INITIAL = { ...EMPTY_PROFILE, email: "", password: "", password_confirmation: "", staff_role_id: "" };

/**
 * Register a staff member: Personal, Employment and Documents, then a review step.
 * Needs Management permissions: without sensitive-data and document access the form cannot be completed.
 * The account is created first (status invited); each chosen file is then uploaded. If any upload fails the
 * modal stays open on the live documents panel so the missing file can be retried while the account stays pending.
 */
export default function RegisterStaffModal({ roles, onSubmit, onClose, documentsApi, canSensitive = false, canDocuments = false }) {
  const [form, setForm] = useState(INITIAL);
  const [files, setFiles] = useState({});
  const [errors, setErrors] = useState({});
  const [stage, setStage] = useState("form");
  const [created, setCreated] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPasswords, setShowPasswords] = useState(false);
  const role = findRole(roles, form.staff_role_id);
  const allowed = canSensitive && canDocuments;
  const dialogRef = useModalDialog(() => { if (!busy) onClose(stage === "documents"); });

  async function submit(event) {
    event.preventDefault();
    setError("");
    if (!allowed) { setError("Registering staff requires Management access to personal data and documents."); return; }
    if (stage === "form") {
      const found = validateRegistration(form, role);
      for (const type of missingRequiredDocuments(files)) found[type] = "Upload this required document.";
      setErrors(found);
      if (Object.keys(found).length) { setError("Complete every required field and document before reviewing."); return; }
      setStage("review");
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const result = await onSubmit(registrationPayload(form));
      const staff = result?.staff;
      setCreated(staff);
      const failures = [];
      for (const doc of REQUIRED_DOCUMENTS.concat([{ type: "employment_contract", label: "Signed contract" }])) {
        if (!files[doc.type]) continue;
        try { await documentsApi.upload(staff.id, doc.type, files[doc.type]); } catch { failures.push(doc.label); }
      }
      setForm({ ...form, password: "", password_confirmation: "" });
      if (failures.length) { setStage("documents"); setError(`The account was created but these files did not upload: ${failures.join(", ")}. The account stays pending until the required documents are stored.`); }
      else onClose(true);
    } catch (caught) {
      setError(caught.message);
      if (caught.fields && Object.keys(caught.fields).length) { setErrors(caught.fields); setStage("form"); }
    } finally { setBusy(false); }
  }

  const fileList = REQUIRED_DOCUMENTS.concat([{ type: "employment_contract", label: "Signed contract" }]).filter((doc) => files[doc.type]);
  return <div className="staff-modal-backdrop"><section ref={dialogRef} className="staff-modal staff-modal-wide" role="dialog" aria-modal="true" aria-labelledby="register-title">
    <h2 id="register-title">{stage === "review" ? "Review staff registration" : stage === "documents" ? "Finish documents" : "Register staff member"}</h2>
    {stage !== "documents" && <p>Creates a pending account. It becomes active when the passport, right to work, tax document and CV are stored. Give the initial password to the staff member securely.</p>}
    {!allowed && <p role="alert">Registering staff requires Management access to personal data and documents.</p>}
    <form onSubmit={submit} noValidate>
      {stage === "review" && <div className="staff-review">
        <p><strong>Name:</strong> {form.given_name} {form.family_name}</p>
        <p><strong>Email:</strong> {form.email}</p>
        <p><strong>Passport:</strong> {maskedPassport(form.passport_number)}</p>
        <p><strong>Address:</strong> Entered ({form.postcode.trim().toUpperCase()})</p>
        <p><strong>Job role:</strong> {role ? `${role.branch || role.department} · ${role.area || ""} · ${role.role_name}` : "Not assigned"}</p>
        <p><strong>System access:</strong> {accessLabel(role?.access_level)}</p>
        <p><strong>Start date:</strong> {form.start_date}</p>
        <p><strong>Salary:</strong> {form.salary_type === "fixed" ? "Fixed annual" : "Hourly"}, amount entered; probation {form.probation_months} months</p>
        <p><strong>Documents:</strong> {fileList.map((doc) => doc.label).join(", ")}{files.employment_contract ? "" : ". Signed contract outstanding"}</p>
        <p>The initial password is hidden. Confirm only if these details are correct.</p>
      </div>}
      {stage === "form" && <>
        <StaffProfileFields idPrefix="invite" form={form} setForm={setForm} errors={errors} roles={roles} canSensitive={canSensitive}>
          <div className="staff-grid">
            <div className="staff-field"><label htmlFor="invite-email">Email</label><input id="invite-email" type="email" autoComplete="off" required value={form.email} aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? "invite-email-error" : undefined} onChange={(event) => setForm({ ...form, email: event.target.value })} />{errors.email && <p id="invite-email-error" role="alert" className="staff-field-error">{errors.email}</p>}</div>
            <div className="staff-field"><label htmlFor="invite-password">Initial password</label><div className="login-password-wrap"><input id="invite-password" className="login-input" type={showPasswords ? "text" : "password"} autoComplete="new-password" minLength={12} maxLength={128} required value={form.password} aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? "invite-password-error" : undefined} onChange={(event) => setForm({ ...form, password: event.target.value })} /><button type="button" onClick={() => setShowPasswords((value) => !value)} aria-label={showPasswords ? "Hide passwords" : "Show passwords"}>{showPasswords ? "Hide" : "Show"}</button></div>{errors.password && <p id="invite-password-error" role="alert" className="staff-field-error">{errors.password}</p>}</div>
            <div className="staff-field"><label htmlFor="invite-password-confirmation">Confirm password</label><input id="invite-password-confirmation" type={showPasswords ? "text" : "password"} autoComplete="new-password" minLength={12} maxLength={128} required value={form.password_confirmation} aria-invalid={Boolean(errors.password_confirmation)} aria-describedby={errors.password_confirmation ? "invite-password-confirmation-error" : undefined} onChange={(event) => setForm({ ...form, password_confirmation: event.target.value })} />{errors.password_confirmation && <p id="invite-password-confirmation-error" role="alert" className="staff-field-error">{errors.password_confirmation}</p>}</div>
          </div>
          <p>Use 12 to 128 characters.</p>
        </StaffProfileFields>
        <fieldset className="staff-fieldset"><legend>Documents</legend>
          <StaffDocumentsPanel canManage={canDocuments} documentsApi={documentsApi} files={files} onFilesChange={setFiles} errors={errors} />
        </fieldset>
      </>}
      {stage === "documents" && created && <StaffDocumentsPanel userId={created.id} canManage={canDocuments} accountStatus={created.status} documentsApi={documentsApi} />}
      {error && <p role="alert">{error}</p>}
      <div className="staff-modal-actions">
        {stage === "documents" ? <button type="button" onClick={() => onClose(true)}>Close</button> : <>
          <button type="button" onClick={stage === "review" ? () => setStage("form") : () => onClose(false)} disabled={busy}>{stage === "review" ? "Back" : "Cancel"}</button>
          <button disabled={busy || !allowed}>{busy ? "Registering…" : stage === "review" ? "Confirm registration" : "Review registration"}</button></>}
      </div>
    </form>
  </section></div>;
}
