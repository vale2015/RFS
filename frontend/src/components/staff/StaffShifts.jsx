"use client";
import { useEffect, useState } from "react";
import { shiftsApi as defaultApi } from "@/lib/payroll-api";

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export function defaultPeriod(now = new Date()) {
  return { from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0)) };
}
const pounds = (value) => (value == null ? null : `£${Number(value).toFixed(2)}`);
const day = (value) => new Date(`${value}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

function wage(person) {
  if (person.pay_type === "hourly") return `${pounds(person.hourly_wage)} per hour`;
  if (person.pay_type) return `${pounds(person.annual_salary)} a year (${pounds(person.hourly_equivalent)} per hour equivalent)`;
  return "No pay rate recorded";
}

/** Management only; the page gate keeps this from mounting (and fetching) for anyone else. */
export default function StaffShifts({ api = defaultApi, initialPeriod }) {
  const [period, setPeriod] = useState(() => initialPeriod || defaultPeriod());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});

  useEffect(() => {
    let active = true;
    api.overview(period.from, period.to)
      .then((result) => { if (active) setData(result); })
      .catch((caught) => { if (active) { setData(null); setError(caught.message); setFieldErrors(caught.fields || {}); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, period.from, period.to]);

  function change(next) { setLoading(true); setError(""); setFieldErrors({}); setPeriod(next); }
  const hasFieldError = Boolean(fieldErrors.from || fieldErrors.to);
  const staff = data?.staff || [];
  return <section className="settings-page rfs-forecast-page" aria-labelledby="staff-shifts-title">
    <header className="rfs-forecast-header"><div>
      <p className="rfs-forecast-kicker">Account / Staff Shifts</p>
      <h1 id="staff-shifts-title">Staff Shifts</h1>
      <p>Every staff member with role, pay and assigned shifts for the chosen period. Demonstration shift data.</p>
    </div></header>
    <form className="staff-grid" onSubmit={(event) => event.preventDefault()} aria-label="Shift period">
      <div className="staff-field"><label htmlFor="shifts-from">From</label>
        <input id="shifts-from" type="date" value={period.from} max={period.to} aria-invalid={fieldErrors.from ? "true" : undefined} aria-describedby={fieldErrors.from ? "shifts-from-error" : undefined} onChange={(event) => event.target.value && change({ ...period, from: event.target.value })} />
        {fieldErrors.from && <p id="shifts-from-error" className="staff-field-error">{fieldErrors.from}</p>}</div>
      <div className="staff-field"><label htmlFor="shifts-to">To</label>
        <input id="shifts-to" type="date" value={period.to} min={period.from} aria-invalid={fieldErrors.to ? "true" : undefined} aria-describedby={fieldErrors.to ? "shifts-to-error" : undefined} onChange={(event) => event.target.value && change({ ...period, to: event.target.value })} />
        {fieldErrors.to && <p id="shifts-to-error" className="staff-field-error">{fieldErrors.to}</p>}</div>
    </form>
    <div aria-live="polite">{loading && <p role="status">Loading shifts…</p>}</div>
    {error && !hasFieldError && <p role="alert" className="staff-field-error">{error}</p>}
    {hasFieldError && <p role="alert" className="staff-field-error">Fix the period above to see shifts.</p>}
    {!loading && !error && staff.length === 0 && <p role="status">No staff found for this period.</p>}
    {staff.map((person) => <article key={person.id} className="profile-card" aria-labelledby={`shift-person-${person.id}`}>
      <h2 id={`shift-person-${person.id}`}>{person.name}</h2>
      <dl>
        <dt>Role</dt><dd>{person.job_role || "No role"}{person.branch ? `, ${person.branch}` : ""}</dd>
        <dt>Pay</dt><dd>{wage(person)}</dd>
        <dt>Total hours</dt><dd>{person.total_hours}</dd>
      </dl>
      {person.shifts.length === 0 ? <p>No shifts in this period.</p> : <div className="staff-table-scroll"><table className="staff-table">
        <caption className="sr-only">Shifts for {person.name}</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Start</th><th scope="col">End</th><th scope="col">Hours</th></tr></thead>
        <tbody>{person.shifts.map((shift) => <tr key={`${shift.date}-${shift.start}`}><th scope="row">{day(shift.date)}</th><td>{shift.start}</td><td>{shift.end}</td><td>{shift.hours}{shift.holiday_approved && <> <strong className="holiday-approved-label">Holidays approved</strong></>}</td></tr>)}</tbody>
      </table></div>}
    </article>)}
  </section>;
}
