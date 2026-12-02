"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import useSession from "@/hooks/useSession";
import { hasPermission, PERMISSIONS } from "@/lib/permissions";
import { payslipsApi as defaultApi, saveBlob } from "@/lib/payroll-api";
import StaffPicker from "./StaffPicker";
import DocumentViewer from "./DocumentViewer";

const monthName = (value) => new Date(`${value}-01T12:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const pounds = (value) => (value == null ? null : `£${Number(value).toFixed(2)}`);

export default function Payslips({ api = defaultApi, save = saveBlob }) {
  const { user } = useSession();
  const isManager = hasPermission(user, PERMISSIONS.VIEW_STAFF_PAYSLIPS);
  const [selected, setSelected] = useState("");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [rowError, setRowError] = useState({});
  const [viewing, setViewing] = useState(null);
  const opener = useRef(null);
  const targetId = isManager && selected ? Number(selected) : null;

  useEffect(() => {
    let active = true;
    setLoading(true); setError(""); setRowError({}); setData(null); setViewing(null);
    api.list(targetId)
      .then((result) => { if (active) setData(result); })
      .catch((caught) => { if (active) setError(caught.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, targetId]);

  async function download(month) {
    setBusy(month); setRowError((value) => ({ ...value, [month]: "" }));
    try { save(await api.download(targetId, month), `payslip-${month}.pdf`); }
    catch (caught) { setRowError((value) => ({ ...value, [month]: caught.status === 409 ? `${caught.message} Ask Management to record a pay rate.` : caught.message })); }
    finally { setBusy(""); }
  }

  // Blob URLs are revoked when the viewer is replaced or closed.
  const release = useCallback((current) => { if (current?.src) URL.revokeObjectURL(current.src); }, []);
  useEffect(() => () => release(viewing), [viewing, release]);

  // #87: same route as Download with ?inline=1; the PDF is shown from a blob URL and never saved.
  async function load(month) {
    const blob = await api.view(targetId, month);
    return { month, src: URL.createObjectURL(blob) };
  }
  const fail = (month, caught) => setRowError((value) => ({ ...value, [month]: caught.status === 409 ? `${caught.message} Ask Management to record a pay rate.` : caught.message }));
  async function view(month, event) {
    opener.current = event?.currentTarget || null;
    setBusy(month); setRowError((value) => ({ ...value, [month]: "" }));
    try { setViewing(await load(month)); } catch (caught) { fail(month, caught); } finally { setBusy(""); }
  }
  function closeViewer() { setViewing(null); const node = opener.current; if (node?.isConnected) setTimeout(() => node.focus(), 0); }
  async function retryView() {
    const { month } = viewing;
    try { setViewing(await load(month)); } catch (caught) { closeViewer(); fail(month, caught); }
  }

  const payslips = data?.payslips || [];
  return <section className="settings-page rfs-forecast-page staff-pay-page" aria-labelledby="payslips-title">
    <header className="rfs-forecast-header"><div>
      <p className="rfs-forecast-kicker">Account / Payslips</p>
      <h1 id="payslips-title">Payslips</h1>
      <p>Gross pay by month, calculated from assigned shifts.</p>
    </div></header>
    <p className="staff-pending" role="note"><strong>Demonstration only.</strong> {data?.notice || "These payslips are demonstration documents, not legal payslips. They show gross pay only, with no tax, National Insurance or pension deductions."}</p>
    {isManager && <StaffPicker id="payslips-staff" value={selected} onChange={setSelected} />}
    <div aria-live="polite">{loading && <p role="status">Loading payslips…</p>}</div>
    {error && <p role="alert" className="staff-field-error">{error}</p>}
    {!loading && !error && payslips.length === 0 && <p role="status">No payslips yet. They appear for months that have assigned shifts.</p>}
    {payslips.length > 0 && <div className="staff-table-scroll"><table className="staff-table staff-payslip-table">
      <caption className="sr-only">Payslips by month</caption>
      <thead><tr><th scope="col">Month</th><th scope="col">Shifts</th><th scope="col">Hours</th><th scope="col">Gross pay</th><th scope="col">Payslip</th></tr></thead>
      <tbody>{payslips.map((slip) => <tr key={slip.month}>
        <th scope="row">{monthName(slip.month)}</th><td data-label="Shifts">{slip.shifts}</td><td data-label="Hours">{slip.hours}</td>
        <td data-label="Gross pay">{pounds(slip.gross_pay) || "No pay rate recorded"}</td>
        <td data-label="Payslip"><div className="staff-document-actions"><button type="button" onClick={(event) => view(slip.month, event)} disabled={Boolean(busy)} aria-label={`View payslip for ${monthName(slip.month)}`}>View</button>
          <button type="button" onClick={() => download(slip.month)} disabled={Boolean(busy)} aria-label={`Download payslip for ${monthName(slip.month)}`}>Download PDF</button></div>
          {busy === slip.month && <p role="status">Preparing PDF…</p>}
          {rowError[slip.month] && <p role="alert" className="staff-field-error">{rowError[slip.month]}</p>}</td>
      </tr>)}</tbody>
    </table></div>}
    {viewing && <DocumentViewer key={viewing.src} title={`Payslip for ${monthName(viewing.month)}`} kind="pdf" src={viewing.src} onClose={closeViewer} onRetry={retryView} />}
  </section>;
}
