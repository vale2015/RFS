// #81 P4: pure helpers for the staff registration and edit forms.
// Rules mirror backend/app/services/staff_profile_validation.py; the server stays authoritative.

export const REQUIRED_DOCUMENTS = [
  { type: "passport", label: "Passport" },
  { type: "right_to_work", label: "Right to work" },
  { type: "tax_number", label: "Tax document" },
  { type: "cv", label: "CV" },
];
export const CONTRACT_DOCUMENT = { type: "employment_contract", label: "Signed contract" };
export const ALL_DOCUMENTS = [...REQUIRED_DOCUMENTS, CONTRACT_DOCUMENT];
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const DOCUMENT_ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";
const DOCUMENT_TYPES_ALLOWED = new Set(["application/pdf", "image/jpeg", "image/png"]);

export const PROFILE_TEXT_FIELDS = ["given_name", "family_name", "date_of_birth", "passport_number", "address_line1", "address_line2", "city", "postcode", "country", "start_date", "salary_type", "salary_amount", "probation_months"];
export const SENSITIVE_FIELDS = ["date_of_birth", "passport_number", "address_line1", "address_line2", "city", "postcode", "salary_amount"];

export const EMPTY_PROFILE = {
  given_name: "", family_name: "", date_of_birth: "", passport_number: "", address_line1: "", address_line2: "",
  city: "", postcode: "", country: "GB", start_date: "", salary_type: "hourly", salary_amount: "", probation_months: "",
};

const ACCESS_LABELS = { manager: "Management", supervisor: "Supervisor", staff: "Staff" };
export const accessLabel = (level) => ACCESS_LABELS[String(level || "").toLowerCase()] || "Not assigned";

export const isManagementRole = (role) => role?.branch === "Management" || role?.access_level === "manager";
export const findRole = (roles, id) => (roles || []).find((role) => String(role.id) === String(id));

// Group job roles by branch, then area, in the order the API supplies them.
export function groupRoles(roles) {
  const groups = [];
  for (const role of roles || []) {
    const branch = role.branch || role.department || "Other";
    const area = role.area || role.department || "General";
    let group = groups.find((item) => item.branch === branch && item.area === area);
    if (!group) { group = { branch, area, label: branch === area ? branch : `${branch} · ${area}`, roles: [] }; groups.push(group); }
    group.roles.push(role);
  }
  return groups;
}

export function maskedPassport(value) {
  const text = String(value || "").replace(/\s+/g, "").toUpperCase();
  return text.length < 5 ? "****" : `****${text.slice(-3)}`;
}

function realDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

const NAME = /^[\p{L}]+(?:[ '’.\-][\p{L}]+)*\.?$/u;

// Returns an object of field -> message; empty means valid. `only` limits checks to the named fields (edit).
export function validateProfile(form, { only = null, today = new Date() } = {}) {
  const errors = {};
  const check = (field, test, message) => { if ((!only || only.includes(field)) && !test) errors[field] = message; };
  const text = (field) => String(form[field] ?? "").trim();
  check("given_name", text("given_name") && NAME.test(text("given_name")), "Enter a given name.");
  check("family_name", text("family_name") && NAME.test(text("family_name")), "Enter a family name.");
  const birth = realDate(text("date_of_birth"));
  check("date_of_birth", birth && birth <= today, "Enter a date of birth as YYYY-MM-DD.");
  check("passport_number", /^[A-Za-z0-9]{5,20}$/.test(text("passport_number").replace(/\s+/g, "")), "Use 5 to 20 letters and digits.");
  check("address_line1", text("address_line1"), "Enter the first address line.");
  check("city", text("city"), "Enter a town or city.");
  check("postcode", /^[A-Za-z0-9][A-Za-z0-9 -]{1,18}[A-Za-z0-9]$/.test(text("postcode")), "Enter a valid postcode.");
  check("start_date", realDate(text("start_date")), "Enter a start date as YYYY-MM-DD.");
  check("salary_type", ["hourly", "fixed"].includes(text("salary_type")), "Choose hourly or fixed.");
  check("salary_amount", /^\d+(\.\d{1,2})?$/.test(text("salary_amount")) && Number(text("salary_amount")) > 0, "Enter an amount greater than zero, with at most 2 decimals.");
  check("probation_months", /^\d{1,2}$/.test(text("probation_months")) && Number(text("probation_months")) <= 12, "Enter whole months from 0 to 12.");
  check("country", !text("country") || /^[A-Za-z]{2}$/.test(text("country")), "Use a 2-letter country code.");
  return errors;
}

export function validateRegistration(form, role) {
  const errors = validateProfile(form);
  const email = String(form.email || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = "Enter a valid email address.";
  if (!form.staff_role_id || !role) errors.staff_role_id = "Choose a job role.";
  else if (isManagementRole(role) && form.salary_type !== "fixed") errors.salary_type = "Management salary is fixed.";
  const password = form.password || "";
  if (password.length < 12 || password.length > 128 || !password.trim()) errors.password = "Use 12 to 128 characters.";
  if (password !== form.password_confirmation) errors.password_confirmation = "Passwords must match.";
  return errors;
}

export function validateDocumentFile(file) {
  if (!file) return "Choose a file.";
  if (!DOCUMENT_TYPES_ALLOWED.has(file.type)) return "Use a PDF, JPEG or PNG file.";
  if (file.size > MAX_DOCUMENT_BYTES) return "The file must be 4 MB or smaller.";
  if (file.size === 0) return "The file is empty.";
  return "";
}

export const missingRequiredDocuments = (files) => REQUIRED_DOCUMENTS.filter((doc) => !files?.[doc.type]).map((doc) => doc.type);

export function registrationPayload(form) {
  const payload = { email: form.email.trim().toLowerCase(), password: form.password, password_confirmation: form.password_confirmation, staff_role_id: Number(form.staff_role_id) };
  for (const field of PROFILE_TEXT_FIELDS) {
    const value = String(form[field] ?? "").trim();
    if (field === "address_line2" && !value) continue;
    payload[field] = field === "probation_months" ? Number(value) : value;
  }
  return payload;
}

// Edit sends only fields that changed, plus the version from the last load.
export function editPayload(form, original, version, revealed = false) {
  const payload = { expected_updated_at: version };
  for (const field of [...PROFILE_TEXT_FIELDS, "staff_role_id"]) {
    const value = String(form[field] ?? "").trim();
    // Blank values keep the stored value, except a cleared address line 2 after an audited reveal.
    if (value === "" && !(field === "address_line2" && revealed && String(original[field] ?? "") !== "")) continue;
    if (value === String(original[field] ?? "").trim()) continue;
    payload[field] = field === "probation_months" ? Number(value) : field === "staff_role_id" ? Number(value) : value;
  }
  return payload;
}

// Completing a profile for an account that has none sends every mandatory field, the job role and the version.
export function completionPayload(form, version) {
  const payload = registrationPayload({ ...form, email: "", password: "", password_confirmation: "" });
  delete payload.email; delete payload.password; delete payload.password_confirmation;
  payload.expected_updated_at = version;
  return payload;
}

export function validateCompletion(form, role) {
  const errors = validateProfile(form);
  if (!form.staff_role_id || !role) errors.staff_role_id = "Choose a job role.";
  else if (isManagementRole(role) && form.salary_type !== "fixed") errors.salary_type = "Management salary is fixed.";
  return errors;
}

export const hasChanges =(payload) => Object.keys(payload).some((key) => key !== "expected_updated_at");

export function profileFlagLabels(member) {
  const labels = [];
  if (member?.profile_incomplete) labels.push("Incomplete profile");
  if (member?.contract_outstanding) labels.push("Contract outstanding");
  return labels;
}

// Management roles are paid a fixed annual salary, so they never show a 0.00 hourly rate.
const gbp = (value) => `£${Number(value).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export function formatRolePay(role) {
  if (role?.pay_type === "fixed") {
    return role.annual_salary == null || role.annual_salary === "" ? "Fixed annual salary" : `Fixed annual salary, ${gbp(role.annual_salary)}`;
  }
  return role?.hourly_rate == null || role.hourly_rate === "" ? "Not set" : gbp(role.hourly_rate);
}
