"use client";
import { accessLabel, findRole, groupRoles, isManagementRole } from "@/lib/staff-profile.mjs";

function Field({ id, label, error, hint, children }) {
  return <div className="staff-field"><label htmlFor={id}>{label}</label>{children}{hint && <small id={`${id}-hint`}>{hint}</small>}{error && <p id={`${id}-error`} role="alert" className="staff-field-error">{error}</p>}</div>;
}

const describe = (id, error, hint) => [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined;

/**
 * Personal and Employment field groups shared by the invite and edit forms.
 * Sensitive inputs are rendered only when `canSensitive` is true (Management with view_staff_sensitive_data).
 * `sensitivePlaceholder` is shown on sensitive inputs in edit mode, where the stored value stays hidden until revealed.
 */
export default function StaffProfileFields({ form, setForm, errors = {}, roles, canSensitive, sensitivePlaceholder = "", idPrefix = "staff", children }) {
  const role = findRole(roles, form.staff_role_id);
  const management = isManagementRole(role);
  const set = (field) => (event) => setForm({ ...form, [field]: event.target.value });
  const text = (field, label, extra = {}) => {
    const id = `${idPrefix}-${field}`;
    return <Field id={id} label={label} error={errors[field]} hint={extra.hint}>
      <input id={id} value={form[field] ?? ""} onChange={set(field)} aria-invalid={Boolean(errors[field])} aria-describedby={describe(id, errors[field], extra.hint)} required={extra.required !== false} {...extra.input} />
    </Field>;
  };
  const sensitive = (field, label, extra = {}) => canSensitive && text(field, label, { ...extra, required: sensitivePlaceholder ? false : extra.required, input: { placeholder: sensitivePlaceholder, ...(extra.input || {}) } });
  const salaryTypeId = `${idPrefix}-salary_type`;
  const groups = groupRoles(roles);
  const pick = (event) => {
    const next = findRole(roles, event.target.value);
    setForm({ ...form, staff_role_id: event.target.value, ...(isManagementRole(next) ? { salary_type: "fixed" } : {}) });
  };
  return <>
    <fieldset className="staff-fieldset"><legend>Personal</legend>
      <div className="staff-grid">
        {text("given_name", "Given name", { input: { autoComplete: "off" } })}
        {text("family_name", "Family name", { input: { autoComplete: "off" } })}
        {sensitive("date_of_birth", "Date of birth", { hint: "YYYY-MM-DD", input: { inputMode: "numeric", placeholder: sensitivePlaceholder || "YYYY-MM-DD" } })}
        {sensitive("passport_number", "Passport number", { hint: "5 to 20 letters and digits", input: { autoComplete: "off", maxLength: 24 } })}
        {sensitive("address_line1", "Address line 1")}
        {sensitive("address_line2", "Address line 2 (optional)", { required: false })}
        {sensitive("city", "Town or city")}
        {sensitive("postcode", "Postcode", { input: { autoComplete: "off", maxLength: 20 } })}
        {text("country", "Country code", { required: false, hint: "Two letters, for example GB", input: { maxLength: 2 } })}
      </div>
      {children}
    </fieldset>
    <fieldset className="staff-fieldset"><legend>Employment</legend>
      <div className="staff-grid">
        <Field id={`${idPrefix}-staff_role_id`} label="Job role" error={errors.staff_role_id}>
          <select id={`${idPrefix}-staff_role_id`} required value={form.staff_role_id} onChange={pick} aria-invalid={Boolean(errors.staff_role_id)} aria-describedby={describe(`${idPrefix}-staff_role_id`, errors.staff_role_id)}>
            <option value="">Choose a job role</option>
            {groups.map((group) => <optgroup key={group.label} label={group.label}>{group.roles.map((item) => <option key={item.id} value={item.id}>{item.role_name}</option>)}</optgroup>)}
          </select>
        </Field>
        <div className="staff-field"><span className="staff-field-label" id={`${idPrefix}-access-label`}>System access</span><p className="staff-readonly" aria-labelledby={`${idPrefix}-access-label`}>{role ? accessLabel(role.access_level) : "Choose a job role"}</p><small>Derived from the job role; it cannot be edited.</small></div>
        {text("start_date", "Start date", { hint: "YYYY-MM-DD", input: { inputMode: "numeric" } })}
        <Field id={salaryTypeId} label="Salary type" error={errors.salary_type} hint={management ? "Management salary is always fixed." : undefined}>
          <select id={salaryTypeId} value={management ? "fixed" : form.salary_type} disabled={management} onChange={set("salary_type")} aria-describedby={describe(salaryTypeId, errors.salary_type, management)}>
            <option value="hourly">Hourly rate</option><option value="fixed">Fixed annual salary</option>
          </select>
        </Field>
        {sensitive("salary_amount", form.salary_type === "fixed" || management ? "Annual salary (£)" : "Hourly rate (£)", { input: { inputMode: "decimal" } })}
        {text("probation_months", "Probation (months)", { hint: "0 to 12", input: { inputMode: "numeric", maxLength: 2 } })}
      </div>
    </fieldset>
  </>;
}
