"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { holidayApi as defaultApi, countHolidayDays } from "@/lib/holiday-api";

const NOTE_MAX = 500;
const STATUS = { pending: "Pending", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const dayText = (value) => new Date(`${value}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const num = (value) => `${Number(value)}`;
const EMPTY = { start: "", end: "", startHalf: false, endHalf: false, note: "" };

const REASON_MAX = 500;
const range = (item) => <>{dayText(item.start_date)}{item.end_date !== item.start_date && <> to {dayText(item.end_date)}</>}</>;

function RejectDialog({ item, busy, error, onCancel, onConfirm }) {
  const [reason, setReason] = useState("");
  const [empty, setEmpty] = useState(false);
  const boxRef = useRef(null);
  const areaRef = useRef(null);
  useEffect(() => { areaRef.current?.focus(); }, []);
  function keys(event) {
    if (event.key === "Escape") { event.stopPropagation(); onCancel(); return; }
    if (event.key !== "Tab") return;
    const nodes = [...boxRef.current.querySelectorAll("textarea, button:not([disabled])")];
    const first = nodes[0]; const last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  function submit(event) {
    event.preventDefault();
    if (!reason.trim()) { setEmpty(true); areaRef.current?.focus(); return; }
    onConfirm(reason.trim());
  }
  return <div className="holiday-dialog-backdrop" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "grid", placeItems: "center", zIndex: 50 }}>
    <div ref={boxRef} role="dialog" aria-modal="true" aria-labelledby="holiday-reject-title" onKeyDown={keys} style={{ background: "#fff", padding: "1.25rem", borderRadius: 8, width: "min(32rem, 92vw)" }}>
      <form onSubmit={submit} noValidate>
        <h2 id="holiday-reject-title">Reject request</h2>
        <p>{item.full_name || "Staff member"}: {range(item)}</p>
        <div className="staff-field"><label htmlFor="holiday-reject-reason">Reason for rejecting (required)</label>
          <textarea id="holiday-reject-reason" ref={areaRef} rows={3} maxLength={REASON_MAX} value={reason} onChange={(e) => { setReason(e.target.value); setEmpty(false); }}
            {...(empty ? { "aria-invalid": "true", "aria-describedby": "holiday-reject-reason-error" } : {})} />
          {empty && <p id="holiday-reject-reason-error" className="staff-field-error">Enter a reason. The requester will see it.</p>}</div>
        {error && <p role="alert" className="staff-field-error">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? "Rejecting…" : "Reject request"}</button>
        <button type="button" onClick={onCancel} disabled={busy}>Keep pending</button>
      </form>
    </div>
  </div>;
}

// formOnly renders just the request form (used inside the chatbot); the model never sees or fills it.
export default function HolidayRequests({ api = defaultApi, canDecide = false, initialTab = "mine", focusId = null, formOnly = false, idPrefix = "holiday" }) {
  const [tab, setTab] = useState(canDecide && initialTab === "decide" ? "decide" : "mine");
  const [pendingData, setPendingData] = useState(null);
  const [pendingLoading, setPendingLoading] = useState(canDecide);
  const [pendingError, setPendingError] = useState("");
  const [deciding, setDeciding] = useState(null);
  const [decideError, setDecideError] = useState({});
  const [rejecting, setRejecting] = useState(null);
  const [rejectError, setRejectError] = useState("");
  const rejectOpener = useRef(null);
  const focusRef = useRef(null);
  const focused = useRef(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(!formOnly);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState(EMPTY);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [fields, setFields] = useState({});
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(null);
  const [rowError, setRowError] = useState({});

  const refresh = useCallback(async () => {
    try { setData(await api.list()); setLoadError(""); }
    catch (caught) { setLoadError(caught.message); }
    finally { setLoading(false); }
  }, [api]);
  useEffect(() => { if (!formOnly) refresh(); }, [refresh, formOnly]);

  const refreshPending = useCallback(async () => {
    if (!canDecide) return;
    try { const result = await api.listPending(); setPendingData(result?.requests || []); setPendingError(""); }
    catch (caught) { setPendingError(caught.message); }
    finally { setPendingLoading(false); }
  }, [api, canDecide]);
  useEffect(() => { refreshPending(); }, [refreshPending]);

  // Move focus to the request a notification pointed at, once it is on screen.
  const loaded = tab === "decide" ? pendingData : data;
  useEffect(() => {
    if (focusId == null || focused.current || !loaded || !focusRef.current) return;
    focused.current = true; focusRef.current.focus();
  }, [focusId, loaded, tab]);

  async function decide(item, action, reason) {
    setDeciding(item.id); setDecideError((value) => ({ ...value, [item.id]: "" })); setRejectError(""); setNotice("");
    try {
      if (action === "approve") await api.approve(item.id); else await api.reject(item.id, reason);
      setRejecting(null); setNotice(action === "approve" ? "The request was approved." : "The request was rejected.");
      await refreshPending();
    } catch (caught) {
      if (action === "reject") setRejectError(caught.message);
      else setDecideError((value) => ({ ...value, [item.id]: caught.message }));
    } finally { setDeciding(null); }
  }
  function closeReject() { setRejecting(null); setRejectError(""); rejectOpener.current?.focus(); }

  const set = (patch) => { setForm((value) => ({ ...value, ...patch })); setFormError(""); setFields({}); setNotice(""); };
  const counted = countHolidayDays(form.start, form.end, form.startHalf, form.endHalf);

  async function submit(event) {
    event.preventDefault();
    if (counted.message) { setFormError(counted.message); return; }
    setSubmitting(true); setFormError(""); setFields({}); setNotice("");
    try {
      await api.create({ start_date: form.start, end_date: form.end, start_half_day: form.startHalf, end_half_day: form.endHalf, ...(form.note.trim() ? { note: form.note.trim() } : {}) });
      setForm(EMPTY); setNotice("Your request was sent and is pending a decision.");
      if (!formOnly) await refresh();
    } catch (caught) {
      setFormError(caught.message); setFields(caught.fields || {});
    } finally { setSubmitting(false); }
  }

  async function cancel(item) {
    setBusy(item.id); setRowError((value) => ({ ...value, [item.id]: "" })); setNotice("");
    try { await api.cancel(item.id); setNotice("The request was cancelled."); await refresh(); }
    catch (caught) { setRowError((value) => ({ ...value, [item.id]: caught.message })); }
    finally { setBusy(null); }
  }

  const allowance = data?.allowance;
  const requests = data?.requests || [];
  const fieldProps = (name) => (fields[name] ? { "aria-invalid": "true", "aria-describedby": `${idPrefix}-${name}-error` } : {});
  const fieldError = (name) => fields[name] && <p id={`${idPrefix}-${name}-error`} className="staff-field-error">{fields[name]}</p>;

  const formNode = <form onSubmit={submit} noValidate aria-labelledby={`${idPrefix}-form-title`}>
      <h2 id={`${idPrefix}-form-title`}>New request</h2>
      <div className="staff-grid">
        <div className="staff-field"><label htmlFor={`${idPrefix}-start`}>Start date</label>
          <input id={`${idPrefix}-start`} type="date" value={form.start} onChange={(e) => set({ start: e.target.value })} required {...fieldProps("start_date")} />{fieldError("start_date")}</div>
        <div className="staff-field"><label htmlFor={`${idPrefix}-end`}>End date</label>
          <input id={`${idPrefix}-end`} type="date" value={form.end} onChange={(e) => set({ end: e.target.value })} required {...fieldProps("end_date")} />{fieldError("end_date")}</div>
        <div className="staff-field"><label><input type="checkbox" checked={form.startHalf} onChange={(e) => set({ startHalf: e.target.checked })} {...fieldProps("start_half_day")} /> Half day on the first day</label>{fieldError("start_half_day")}</div>
        <div className="staff-field"><label><input type="checkbox" checked={form.endHalf} onChange={(e) => set({ endHalf: e.target.checked })} {...fieldProps("end_half_day")} /> Half day on the last day</label>{fieldError("end_half_day")}</div>
      </div>
      <div className="staff-field"><label htmlFor={`${idPrefix}-note`}>Note (optional)</label>
        <textarea id={`${idPrefix}-note`} value={form.note} maxLength={NOTE_MAX} rows={3} onChange={(e) => set({ note: e.target.value })} {...fieldProps("note")} />
        <small>{form.note.length} of {NOTE_MAX} characters</small>{fieldError("note")}</div>
      <p role="status" data-testid="counted-days">{counted.days != null ? `This request counts ${num(counted.days)} ${counted.days === 1 ? "day" : "days"} (Tuesday to Sunday; half days count 0.5).` : counted.message}</p>
      {formError && <p role="alert" className="staff-field-error">{formError}</p>}
      {notice && <p role="status">{notice}</p>}
      <button type="submit" disabled={submitting}>{submitting ? "Sending…" : "Send request"}</button>
    </form>;

  if (formOnly) return <section className="holiday-chat-form" aria-label="Holiday request form">{formNode}</section>;

  return <section className="settings-page rfs-forecast-page staff-pay-page" aria-labelledby="holiday-title">
    <header className="rfs-forecast-header"><div>
      <p className="rfs-forecast-kicker">Account / Holiday Requests</p>
      <h1 id="holiday-title">Holiday Requests</h1>
      <p>Request time off and follow your requests. The restaurant is closed on Mondays, so Mondays are not counted.</p>
    </div></header>

    <div aria-live="polite">{loading && <p role="status">Loading holiday requests…</p>}</div>
    {loadError && <p role="alert" className="staff-field-error">{loadError}</p>}

    {allowance && <section aria-labelledby="holiday-allowance"><h2 id="holiday-allowance">Allowance {allowance.year}</h2>
      <dl className="staff-grid">
        <div><dt>Earned to date</dt><dd>{num(allowance.earned)} days</dd></div>
        <div><dt>Approved</dt><dd>{num(allowance.approved)} days</dd></div>
        <div><dt>Pending</dt><dd>{num(allowance.pending)} days</dd></div>
        <div><dt>Remaining</dt><dd>{num(allowance.remaining)} days</dd></div>
      </dl></section>}

    {canDecide && <div role="tablist" aria-label="Holiday requests" className="staff-tabs">
      <button type="button" role="tab" id="holiday-tab-mine" aria-selected={tab === "mine"} aria-controls="holiday-panel-mine" onClick={() => { setTab("mine"); setNotice(""); }}>My requests</button>
      <button type="button" role="tab" id="holiday-tab-decide" aria-selected={tab === "decide"} aria-controls="holiday-panel-decide" onClick={() => { setTab("decide"); setNotice(""); }}>To decide{pendingData?.length ? ` (${pendingData.length})` : ""}</button>
    </div>}

    {canDecide && tab === "decide" && <section id="holiday-panel-decide" role="tabpanel" aria-labelledby="holiday-tab-decide">
      <h2>To decide</h2>
      <div aria-live="polite">{pendingLoading && <p role="status">Loading requests to decide…</p>}</div>
      {pendingError && <p role="alert" className="staff-field-error">{pendingError}</p>}
      {notice && <p role="status">{notice}</p>}
      {!pendingLoading && !pendingError && pendingData?.length === 0 && <p role="status">No requests are waiting for a decision.</p>}
      {pendingData?.length > 0 && <div className="staff-table-scroll"><table className="staff-table">
        <caption className="sr-only">Holiday requests waiting for a decision</caption>
        <thead><tr><th scope="col">Requester</th><th scope="col">Dates</th><th scope="col">Days</th><th scope="col">Note</th><th scope="col">Action</th></tr></thead>
        <tbody>{pendingData.map((item) => { const target = Number(focusId) === item.id; const who = `${item.full_name || "staff member"} (${dayText(item.start_date)})`;
          return <tr key={item.id} ref={target ? focusRef : null} tabIndex={target ? -1 : undefined} aria-current={target ? "true" : undefined} data-highlight={target ? "true" : undefined} style={target ? { outline: "2px solid #c8102e", background: "#fff4f4" } : undefined}>
          <th scope="row">{item.full_name || "Staff member"}{item.job_role ? <small> ({item.job_role})</small> : null}</th>
          <td data-label="Dates">{range(item)}</td>
          <td data-label="Days">{num(item.days)}</td>
          <td data-label="Note">{item.note || ""}</td>
          <td data-label="Action">
            <button type="button" onClick={() => decide(item, "approve")} disabled={deciding === item.id} aria-label={`Approve request from ${who}`}>Approve</button>
            <button type="button" onClick={(e) => { rejectOpener.current = e.currentTarget; setRejectError(""); setRejecting(item); }} disabled={deciding === item.id} aria-label={`Reject request from ${who}`}>Reject</button>
            {decideError[item.id] && <p role="alert" className="staff-field-error">{decideError[item.id]}</p>}</td>
        </tr>; })}</tbody>
      </table></div>}
    </section>}
    {rejecting && <RejectDialog item={rejecting} busy={deciding === rejecting.id} error={rejectError} onCancel={closeReject} onConfirm={(reason) => decide(rejecting, "reject", reason)} />}

    <div id="holiday-panel-mine" hidden={canDecide && tab !== "mine"} {...(canDecide ? { role: "tabpanel", "aria-labelledby": "holiday-tab-mine" } : {})}>
    {formNode}

    <section aria-labelledby="holiday-mine"><h2 id="holiday-mine">My requests</h2>
      {!loading && !loadError && requests.length === 0 && <p role="status">You have no holiday requests yet.</p>}
      {requests.length > 0 && <div className="staff-table-scroll"><table className="staff-table">
        <caption className="sr-only">My holiday requests</caption>
        <thead><tr><th scope="col">Dates</th><th scope="col">Days</th><th scope="col">Status</th><th scope="col">Details</th><th scope="col">Action</th></tr></thead>
        <tbody>{requests.map((item) => { const target = tab === "mine" && Number(focusId) === item.id; return <tr key={item.id} ref={target ? focusRef : null} tabIndex={target ? -1 : undefined} aria-current={target ? "true" : undefined} style={target ? { outline: "2px solid #c8102e", background: "#fff4f4" } : undefined}>
          <th scope="row">{range(item)}</th>
          <td data-label="Days">{num(item.days)}</td>
          <td data-label="Status">{STATUS[item.status] || item.status}</td>
          <td data-label="Details">{item.status === "rejected" && item.decision_reason ? `Reason: ${item.decision_reason}` : item.note || ""}</td>
          <td data-label="Action">{item.status === "pending" && <button type="button" onClick={() => cancel(item)} disabled={busy === item.id} aria-label={`Cancel request for ${dayText(item.start_date)}`}>Cancel</button>}
            {rowError[item.id] && <p role="alert" className="staff-field-error">{rowError[item.id]}</p>}</td>
        </tr>; })}</tbody>
      </table></div>}
    </section>
    </div>
  </section>;
}
