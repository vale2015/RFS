"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import StaffDocumentsPanel from "@/components/staff/StaffDocumentsPanel";
import { documentLabel, editableSteps, nextStaffField, snapshotRows, stepFor, STAFF_FIELDS } from "@/lib/chatbot-staff.mjs";
import { detectSensitiveInput, SENSITIVE_INPUT_REPLY } from "@/lib/sensitive-input.mjs";
import { findRole, groupRoles, isManagementRole, validateProfile } from "@/lib/staff-profile.mjs";

async function request(path, method = "GET", body) {
  const form = typeof FormData !== "undefined" && body instanceof FormData;
  const response = await fetch(`/api/backend/staff${path}`, { method, cache: "no-store", headers: body && !form ? { "Content-Type": "application/json" } : {}, body: body ? (form ? body : JSON.stringify(body)) : undefined });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const details = data?.error?.fields;
    const duplicate = data?.error?.code === "DUPLICATE_EMAIL";
    const message = response.status === 409 ? duplicate ? "An account already uses this email address. Change the email and review again." : `${data?.error?.message || "This draft changed or expired."} Reload the draft before confirming.` : response.status === 403 ? "Manager permission is required. No change was made." : response.status === 429 ? "Too many requests. Please wait before trying again." : typeof data?.error?.message === "string" ? data.error.message : "The staff service is unavailable. No change has been confirmed.";
    const error = new Error(message + (details && typeof details === "object" ? ` ${Object.values(details).filter((value) => typeof value === "string").join(" ")}` : ""));
    error.status = response.status;
    error.stale = response.status === 409 && !duplicate;
    throw error;
  }
  return data;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Instant feedback for one field; the server validates every value again.
function fieldProblem(key, value) {
  if (key === "email") return EMAIL.test(value) && value.length <= 254 ? "" : "Enter a valid email address.";
  if (key === "country" && !value) return "";
  return validateProfile({ [key]: value }, { only: [key] })[key] || "";
}

function Snapshot({ value, title, roles }) {
  const rows = snapshotRows(value, roles);
  if (!rows.length) return null;
  return <div><h4>{title}</h4><dl>{rows.map(([key, shown]) => <div key={key}><dt>{key}</dt><dd>{shown}</dd></div>)}</dl></div>;
}

const StaffConversation = forwardRef(function StaffConversation({ command, actorId, onOtherControls, onExit, onBusyChange, onDraftChange }, ref) {
  const [action, setAction] = useState(null);
  const [target, setTarget] = useState(null);
  const [roles, setRoles] = useState([]);
  const [matches, setMatches] = useState(null);
  const [field, setField] = useState(null);
  const [input, setInput] = useState("");
  const [fieldError, setFieldError] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState(null);
  const [stale, setStale] = useState(false);
  const [mode, setMode] = useState(command.kind);
  const inputRef = useRef(null);
  const passwordRef = useRef(null);
  const choicesRef = useRef(null);
  const roleChoicesRef = useRef(null);
  const matchesRef = useRef(null);
  const editFieldsRef = useRef(null);
  const documentsRef = useRef(null);
  const reviewRef = useRef(null);
  const confirmRef = useRef(null);
  const finishRef = useRef(null);
  const reloadRef = useRef(null);
  const actionRef = useRef(null);
  const pointerKey = `rfs-staff-action:${actorId}`;

  function remember(next) {
    actionRef.current = next;
    setAction(next);
    if (next) sessionStorage.setItem(pointerKey, JSON.stringify({ id: next.id, revision: next.revision }));
    else sessionStorage.removeItem(pointerKey);
  }

  async function run(task) {
    setBusy(true); setNotice("");
    try { await task(); }
    catch (error) { setNotice(error.message); if (error.stale) setStale(true); }
    finally { setBusy(false); }
  }

  async function cancel() {
    setPassword(""); setConfirmation(""); setShowPasswords(false); setInput(""); setFieldError("");
    if (busy) throw new Error("Wait for the current staff request before cancelling.");
    if (actionRef.current && ["draft", "review"].includes(actionRef.current.state)) await request(`/chat-actions/${actionRef.current.id}`, "DELETE");
    remember(null); setMatches(null); setResult(null); setField(null); setTarget(null);
  }
  useImperativeHandle(ref, () => ({ cancel }));
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  // The chat guard needs to know while a draft exists (date of birth and postcode patterns).
  useEffect(() => { onDraftChange?.(Boolean(action && ["draft", "review"].includes(action.state))); }, [action, onDraftChange]);

  // The panel reads and uploads through the draft; pending files have no download until the account exists.
  const documentsApi = useMemo(() => ({
    list: async () => {
      const saved = (await request(`/chat-actions/${actionRef.current.id}`)).action;
      actionRef.current = saved; setAction(saved);
      return { documents: (saved.documents || []).map((document) => ({ ...document, state: "stored" })) };
    },
    upload: async (_id, type, file) => {
      const form = new FormData();
      form.append("doc_type", type); form.append("file", file);
      const saved = (await request(`/chat-actions/${actionRef.current.id}/documents`, "POST", form)).action;
      remember(saved); setStale(false);
      return { account_activated: false };
    },
    signedUrl: async () => { throw new Error("Documents can be downloaded after the account is created."); },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  async function lookup(query) {
    if (query.length < 2 || query.length > 80) { setNotice("Enter 2 to 80 characters of the name or email."); return; }
    // #81 P5: a personal value typed into the lookup box is never sent or kept.
    if (detectSensitiveInput(query, { staffDraft: true })) { setInput(""); setNotice(SENSITIVE_INPUT_REPLY); return; }
    const data = await request(`/chat-lookup?query=${encodeURIComponent(query)}`);
    setMatches(data.matches || []); setInput("");
    setNotice(data.more ? "More accounts match. Narrow the name or use the full email." : "Choose the exact account below. No account is selected automatically.");
  }

  async function restore() {
    const current = await request("/chat-actions/current");
    if (current.action) { remember(current.action); if (current.action.kind === "edit") setTarget((await request(`/${current.action.target_user_id}`)).staff); setStale(false); return true; }
    let pointer;
    try { pointer = JSON.parse(sessionStorage.getItem(pointerKey) || "null"); } catch { /* Only an action pointer is stored. */ }
    if (pointer?.id) {
      try {
        const saved = await request(`/chat-actions/${encodeURIComponent(pointer.id)}`);
        if (saved.action?.state === "completed" && saved.action.result) { remember(saved.action); setResult(saved.action.result); return true; }
      } catch { /* An expired/deleted pointer must not prevent starting again. */ }
    }
    remember(null); setStale(false); return false;
  }

  useEffect(() => {
    let alive = true;
    void run(async () => {
      const data = await request("/roles");
      if (!alive) return;
      setRoles(data.roles || []);
      if (await restore()) return;
      if (command.kind === "register") remember((await request("/chat-actions", "POST", { kind: "register" })).action);
      else if (command.kind === "edit" && command.query) await lookup(command.query);
    });
    return () => { alive = false; };
    // Starting/restoring is tied to this protected workspace instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeField = field || (action ? nextStaffField(action) : null);
  const step = activeField ? stepFor(activeField) : null;
  const draftRole = findRole(roles, action?.draft?.staff_role_id);
  const missingDocuments = action?.kind === "register" ? action.missing_documents || [] : [];
  const showDocuments = Boolean(action && action.state !== "review" && (action.kind === "edit" || (!activeField && action.state === "draft")));
  const isTextStep = step && !["role", "choice"].includes(step.kind);
  const focusStep = result ? "finish" : stale && !field ? "reload"
    : activeField ? (isTextStep ? "input" : "roles")
      : action?.state === "review" ? (action.kind === "register" ? "password" : "confirm")
        : action ? (action.kind === "edit" && !Object.keys(action.draft || {}).length ? "fields" : missingDocuments.length ? "documents" : "review")
          : matches?.length ? "matches" : mode === "edit" ? "input" : "choices";
  useEffect(() => {
    if (busy) return;
    const element = {
      input: inputRef.current,
      password: passwordRef.current,
      choices: choicesRef.current?.querySelector("button:not(:disabled)"),
      roles: roleChoicesRef.current?.querySelector("button:not(:disabled)"),
      matches: matchesRef.current?.querySelector("button:not(:disabled)"),
      fields: editFieldsRef.current?.querySelector("summary"),
      documents: documentsRef.current?.querySelector("input[type=file]"),
      review: reviewRef.current,
      confirm: confirmRef.current,
      finish: finishRef.current,
      reload: reloadRef.current,
    }[focusStep];
    element?.focus();
  }, [busy, focusStep, activeField]);

  async function saveField(value) {
    if (!activeField || !action || busy) return;
    await run(async () => {
      const next = (await request(`/chat-actions/${action.id}`, "PATCH", { [activeField]: value })).action;
      remember(next); setStale(false); setInput(""); setFieldError(""); setField(null); setPassword(""); setConfirmation(""); setShowPasswords(false);
    });
  }

  function submitText(event) {
    event.preventDefault();
    const value = input.trim();
    const problem = value || !step.optional ? fieldProblem(activeField, value) : "";
    setFieldError(problem);
    if (!problem) void saveField(value);
  }

  async function confirm() {
    const secrets = action.kind === "register" ? { password, password_confirmation: confirmation } : {};
    setPassword(""); setConfirmation(""); setShowPasswords(false);
    await run(async () => {
      try {
        const data = await request(`/chat-actions/${action.id}/confirm`, "POST", { confirm: true, revision: action.revision, ...secrets });
        setResult(data.staff); remember({ ...action, state: "completed", result: data.staff });
      } catch (error) {
        // A lost response is resolved by reading its receipt, never replaying a password.
        const saved = await request(`/chat-actions/${action.id}`).catch(() => null);
        if (saved?.action?.state === "completed" && saved.action.result) { remember(saved.action); setResult(saved.action.result); }
        else throw error;
      }
    });
  }

  const passwordError = !password ? "Enter a password." : !password.trim() ? "Password cannot contain only whitespace." : password.length < 12 ? "Password needs at least 12 characters." : password.length > 128 ? "Password must be 128 characters or fewer." : "";
  const confirmationError = !confirmation ? "Enter the password again to confirm it." : password !== confirmation ? "Passwords do not match." : "";
  const finalLabel = action?.kind === "register" ? "Create staff account" : "Save account changes";
  const salaryOptions = step?.kind === "choice" ? step.options.filter(([value]) => !(isManagementRole(draftRole) && value === "hourly")) : [];
  const amountHint = action?.draft?.salary_type === "fixed" ? "The annual salary, with at most 2 decimals." : "The hourly rate, with at most 2 decimals.";
  const documents = action?.documents || [];

  return <section className="staff-conversation" aria-label="Private staff conversation">
    <h3>{action?.kind === "register" ? "Register a staff member" : "Manage staff"}</h3>
    <p>Private staff workspace · Drafts expire after 30 minutes.</p><details className="staff-privacy"><summary>How your details are protected</summary><p>Staff details, documents and passwords go straight to the secure staff service. They stay out of AI and the general chat. Type them only in the fields below. Passwords are sent only when you create the account.</p></details>
    {busy && <p role="status">Checking staff details…</p>}
    {notice && <p role="alert">{notice}</p>}
    {stale && <button ref={reloadRef} type="button" disabled={busy} onClick={() => run(async () => { setPassword(""); setConfirmation(""); setShowPasswords(false); if (!await restore()) setMode("choose"); })}>Reload draft</button>}
    {result ? <><p role="status">{result.status === "active" ? "The account change is confirmed and verified." : "The account change is confirmed and verified. The account stays pending until its required documents are stored."}</p><Snapshot title="Saved account" value={result} roles={roles} /><button ref={finishRef} type="button" onClick={() => { remember(null); onExit(); }}>Finish</button></> : <>
      {!action && mode === "choose" && <div ref={choicesRef}><p>What would you like to do?</p><button type="button" disabled={busy} onClick={() => run(async () => { setMode("register"); remember((await request("/chat-actions", "POST", { kind: "register" })).action); })}>Register a staff member</button><button type="button" disabled={busy} onClick={() => setMode("edit")}>Edit a staff member</button></div>}
      {!action && mode === "edit" && <form onSubmit={(event) => { event.preventDefault(); void run(() => lookup(input.trim())); }}><label htmlFor="staff-private-reply">Whose account should I edit? Enter a name or email.</label><input ref={inputRef} id="staff-private-reply" autoComplete="off" maxLength={80} value={input} onChange={(event) => setInput(event.target.value)} disabled={busy} /><button disabled={busy || input.trim().length < 2}>Find account</button></form>}
      {matches && <div ref={matchesRef} aria-label="Matching staff accounts">{matches.length === 0 && <p>No matching accounts. Try the full name or email.</p>}{matches.map((member) => <button key={member.id} type="button" disabled={busy} onClick={() => run(async () => { remember((await request("/chat-actions", "POST", { kind: "edit", target_user_id: member.id })).action); setTarget(member); setMatches(null); })}>{member.full_name} · {member.email} · #{member.id} · {member.status}</button>)}</div>}
      {action && <>
        {action.state !== "review" && <Snapshot title={action.kind === "edit" ? "Selected account" : "Registration draft"} value={action.kind === "edit" ? action.before || target : { ...action.draft, staff_role_name: draftRole?.role_name }} roles={roles} />}
        {step && <div ref={roleChoicesRef}><p>{STAFF_FIELDS[activeField]}: {step.kind === "role" ? "Choose the job role. System access follows the role." : step.kind === "choice" ? isManagementRole(draftRole) ? "Management roles are paid a fixed annual salary." : "Choose how this person is paid." : `Enter the value below. ${activeField === "salary_amount" ? amountHint : step.hint || ""} Do not enter a password here.`}</p>
          {step.kind === "role" ? groupRoles(roles).map((group) => <fieldset key={group.label}><legend>{group.label}</legend>{group.roles.map((role) => <button key={role.id} type="button" disabled={busy} onClick={() => saveField(role.id)}>{role.role_name}</button>)}</fieldset>)
            : step.kind === "choice" ? salaryOptions.map(([value, label]) => <button key={value} type="button" disabled={busy} onClick={() => saveField(value)}>{label}</button>)
              : <form onSubmit={submitText} noValidate><label htmlFor="staff-private-reply">{STAFF_FIELDS[activeField]}</label><input ref={inputRef} id="staff-private-reply" type={step.kind === "email" ? "email" : "text"} inputMode={["amount", "number"].includes(step.kind) ? "decimal" : undefined} maxLength={step.maxLength} autoComplete="off" spellCheck={false} aria-invalid={Boolean(fieldError)} aria-describedby={fieldError ? "staff-private-error" : undefined} value={input} onChange={(event) => { setInput(event.target.value); setFieldError(""); }} disabled={busy} /><button disabled={busy || (!input.trim() && !step.optional)}>{step.optional && !input.trim() ? "Skip" : "Continue"}</button>{fieldError && <p id="staff-private-error" role="alert" className="staff-field-error">{fieldError}</p>}</form>}
        </div>}
        {!activeField && action.state !== "review" && <p>{action.kind === "edit" ? "Choose a field to change or add a document, then review the change." : "Add the required documents, then review the proposed account."}</p>}
        {showDocuments && <div ref={documentsRef}><StaffDocumentsPanel key={action.id} userId={action.id} canManage documentsApi={documentsApi} allowDownload={false} /></div>}
        <details ref={editFieldsRef} className="staff-edit-details"><summary>Edit details</summary><div aria-label="Correct staff details">{editableSteps(action.kind).map((item) => <button key={item.key} type="button" disabled={busy} onClick={() => { setField(item.key); setInput(""); setFieldError(""); setPassword(""); setConfirmation(""); setShowPasswords(false); }}>{`Change ${STAFF_FIELDS[item.key].toLowerCase()}`}</button>)}</div></details>
        {!activeField && action.state !== "review" && <button ref={reviewRef} type="button" disabled={busy || stale || missingDocuments.length > 0} onClick={() => run(async () => remember((await request(`/chat-actions/${action.id}/review`, "POST")).action))}>Review change</button>}
        {!activeField && action.state !== "review" && missingDocuments.length > 0 && <p className="staff-doc-summary">Still needed before review: {missingDocuments.map(documentLabel).join(", ")}.</p>}
        {action.state === "review" && !field && <div aria-label="Confirm staff change"><Snapshot title={action.kind === "register" ? "Account details" : "Before"} value={action.kind === "register" ? action.after : action.before} roles={roles} />{action.kind === "edit" && <Snapshot title="After" value={action.after} roles={roles} />}
          {documents.length > 0 && <div><h4>Documents</h4><ul>{documents.map((document) => <li key={document.id}>{documentLabel(document.doc_type)}: ready to store</li>)}</ul>{action.kind === "register" && !documents.some((document) => document.doc_type === "employment_contract") && <p>Signed contract: outstanding. It can be added later and does not delay activation.</p>}</div>}
          <p>{action.kind === "register" ? "Check the details, then set a password to create this account. It becomes active as soon as the four required documents are stored." : "Check the before and after details, then save your changes."}</p>
          {action.kind === "register" && <div className="staff-passwords">
            <p id="staff-password-rule">Use 12–128 characters. A password cannot contain only whitespace.</p>
            <label htmlFor="staff-secure-password">Password</label><input ref={passwordRef} id="staff-secure-password" type={showPasswords ? "text" : "password"} minLength={12} maxLength={128} autoComplete="new-password" aria-describedby="staff-password-rule staff-password-feedback" aria-invalid={Boolean(passwordError)} value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} />
            <p id="staff-password-feedback" className="staff-field-feedback" aria-live="polite">{passwordError || "Password meets the requirements."}</p>
            <label htmlFor="staff-secure-confirmation">Confirm password</label><input id="staff-secure-confirmation" type={showPasswords ? "text" : "password"} autoComplete="new-password" aria-describedby="staff-confirmation-feedback" aria-invalid={Boolean(confirmationError)} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={busy} />
            <p id="staff-confirmation-feedback" className="staff-field-feedback" aria-live="polite">{confirmationError || "Passwords match."}</p>
            <label className="staff-show-passwords"><input type="checkbox" checked={showPasswords} onChange={(event) => setShowPasswords(event.target.checked)} disabled={busy} />Show passwords</label>
          </div>}
          <button ref={confirmRef} className="staff-primary-action" type="button" disabled={busy || stale || (action.kind === "register" && Boolean(passwordError || confirmationError))} onClick={confirm}>{busy ? "Saving…" : finalLabel}</button>
        </div>}
      </>}
      <button type="button" disabled={busy} onClick={() => run(async () => { await cancel(); onExit(); })}>Cancel staff change</button>
    </>}
    {(!action || result) && <button type="button" disabled={busy} onClick={onOtherControls}>Other staff controls</button>}
  </section>;
});
export default StaffConversation;
