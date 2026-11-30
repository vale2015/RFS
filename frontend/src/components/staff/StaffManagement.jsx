"use client";
import { useEffect, useMemo, useState } from "react";
import useStaff from "@/hooks/useStaff";
import useSession from "@/hooks/useSession";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import StaffFilters from "./StaffFilters";
import StaffTable from "./StaffTable";
import InviteStaffModal from "./InviteStaffModal";
import ActivationLinkDialog from "./ActivationLinkDialog";
import EditStaffModal from "./EditStaffModal";
import StaffStatusDialog from "./StaffStatusDialog";
import StaffResetDialog from "./StaffResetDialog";

export default function StaffManagement({ initialSearch = "" }) {
  const [filters, setFilters] = useState({ search: initialSearch, status: "", role: "", staff_role_id: "" });
  useEffect(() => setFilters((current) => ({ ...current, search: initialSearch })), [initialSearch]);
  const stable = useMemo(() => filters, [filters]);
  const api = useStaff(stable);
  const { user } = useSession();
  const canSensitive = hasPermission(user, PERMISSIONS.VIEW_STAFF_SENSITIVE_DATA);
  const canDocuments = hasPermission(user, PERMISSIONS.MANAGE_STAFF_DOCUMENTS);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [link, setLink] = useState(null);
  const [edit, setEdit] = useState(null);
  const [statusAction, setStatusAction] = useState(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [resetAction, setResetAction] = useState(null);
  const [resetBusy, setResetBusy] = useState(false);
  const [notice, setNotice] = useState("");

  async function perform(task, message) {
    try {
      const result = await task();
      setNotice(message);
      return result;
    } catch (error) {
      setNotice(error.message);
      throw error;
    }
  }

  async function confirmReset() {
    if (!resetAction || resetBusy) return;
    setResetBusy(true);
    try {
      const result = await perform(() => api.reset(resetAction.id), "Password-reset link generated.");
      setResetAction(null);
      setLink(result);
    } catch {
      // The notice above reports the error; a failed request is never retried automatically.
    } finally {
      setResetBusy(false);
    }
  }

  return <div className="rfs-forecast-page">
    <header className="rfs-forecast-header"><div><p className="rfs-forecast-kicker">Team / Access</p><h1>Staff Management</h1><p>Manage application access separately from operational restaurant roles.</p></div>{canSensitive && canDocuments && <button type="button" className="rfs-page-action" onClick={() => setRegisterOpen(true)}>Register staff member</button>}</header>
    <div aria-live="polite">{notice && <p className="staff-notice">{notice}</p>}</div>
    <StaffFilters value={filters} onChange={setFilters} roles={api.roles} />
    {api.loading ? <section className="dashboard-panel rfs-forecast-state" role="status">Loading staff accounts…</section> : api.error ? <section className="dashboard-panel rfs-forecast-state" role="alert"><h2>Staff accounts unavailable</h2><p>{api.error}</p></section> : <StaffTable staff={api.staff} onEdit={setEdit} onStatus={(member, status) => setStatusAction({ member, status })} onReset={setResetAction} />}
    {registerOpen && <InviteStaffModal roles={api.roles} documentsApi={api.documents} canSensitive={canSensitive} canDocuments={canDocuments} onClose={(done) => { setRegisterOpen(false); if (done) { api.refresh(); setNotice("Staff member registered. The account is active once passport, right to work, tax document and CV are stored."); } }} onSubmit={(values) => perform(() => api.register(values), "Staff member registered.")} />}
    {link && <ActivationLinkDialog result={link} onClose={() => setLink(null)} />}
    {edit && <EditStaffModal member={edit} roles={api.roles} documentsApi={api.documents} canSensitive={canSensitive} canDocuments={canDocuments} onClose={() => { setEdit(null); api.refresh?.(); }} onSubmit={async (values) => { await perform(() => api.update(edit.id, values), "Staff account updated."); setEdit(null); }} onComplete={async (values) => { await perform(() => api.completeProfile(edit.id, values), "Staff profile completed."); setEdit(null); }} />}
    {statusAction && <StaffStatusDialog {...statusAction} busy={statusBusy} onClose={() => setStatusAction(null)} onConfirm={async () => {
      if (statusBusy) return;
      setStatusBusy(true);
      try { await perform(() => api.status(statusAction.member.id, statusAction.status), "Account status updated."); setStatusAction(null); }
      catch { /* The notice above reports the error; no automatic retry. */ }
      finally { setStatusBusy(false); }
    }} />}
    {resetAction && <StaffResetDialog member={resetAction} busy={resetBusy} onClose={() => setResetAction(null)} onConfirm={confirmReset} />}
  </div>;
}
