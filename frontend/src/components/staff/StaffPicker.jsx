"use client";
import { useEffect, useState } from "react";
import { staffPickerApi } from "@/lib/payroll-api";

/** Management-only picker. value "" means the signed-in user's own data. */
export default function StaffPicker({ id, value, onChange, api = staffPickerApi }) {
  const [staff, setStaff] = useState([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api.list().then((result) => { if (active) setStaff(result.staff || []); }).catch((caught) => { if (active) setError(caught.message); });
    return () => { active = false; };
  }, [api]);
  return <div className="staff-field">
    <label htmlFor={id}>Staff member</label>
    <select id={id} value={value} onChange={(event) => onChange(event.target.value)} aria-describedby={error ? `${id}-error` : undefined}>
      <option value="">My own</option>
      {staff.map((person) => <option key={person.id} value={String(person.id)}>{person.full_name}</option>)}
    </select>
    {error && <p id={`${id}-error`} role="alert" className="staff-field-error">Staff list unavailable: {error}</p>}
  </div>;
}
