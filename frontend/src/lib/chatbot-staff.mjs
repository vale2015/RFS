const POLITE_PREFIX = /^(?:(?:please|kindly)\s+|(?:can|could|would|will)\s+you\s+|help\s+me\s+(?:to\s+)?|i\s+(?:(?:want|need)\s+(?:you\s+)?to|would\s+like\s+(?:you\s+)?to)\s+)/i;
const NON_STAFF_SUBJECT = /^(?:(?:a|an|the|my|new|another|this|that|current)\s+)*(?:reports?|dates?|calendar|bookings?|reservations?|weather|events?|forecasts?|concerts?|sports|meetings?|tickets?|chat|conversation)\b/i;
const CREDENTIAL_TEXT = /\b(password|passphrase|token|secret|authorization|bearer|api[_ -]?key)\b/i;
const ACCOUNT_OPERATIONS = /\b(register(?:s|ed|ing)?|registration|add(?:s|ed|ing)?|invit(?:e[ds]?|ing|ation)|edit(?:s|ed|ing)?|updat(?:e[ds]?|ing)|chang(?:e[ds]?|ing)|suspend(?:s|ed|ing)?|deactivat(?:e[ds]?|ing|ion)|reactivat(?:e[ds]?|ing|ion)|activat(?:e[ds]?|ing|ion)|reset(?:s|ting)?)\b/gi;
const DIRECT_OPERATION = /^(register|add|invite|edit|update|change|suspend|deactivate|reactivate|activate)\b\s*(.*)$/i;

function nonStaffSubject(subject) {
  const clause = subject.split(/\b(?:and|also|then|but)\b|[;!?]/i)[0].trim();
  return NON_STAFF_SUBJECT.test(clause)
    || NON_STAFF_SUBJECT.test(clause.replace(/^(?:for|to|at|with)\s+/i, ""))
    || /\b(?:to|for)\s+(?:(?:a|the)\s+)?(?:concert|event|meeting)\b/i.test(clause);
}

function requiresPrivateClarification(value) {
  // This is a privacy boundary, not a natural-language execution engine.
  // Credential-bearing and mixed/unparsed account operations must never fall
  // through to the general transcript, provider, or an inferred draft/query.
  if (CREDENTIAL_TEXT.test(value)) return true;
  const operations = [...value.matchAll(ACCOUNT_OPERATIONS)];
  const accountOperations = operations.filter((operation, index) => {
    const end = operations[index + 1]?.index ?? value.length;
    return !nonStaffSubject(value.slice(operation.index + operation[0].length, end));
  });
  return accountOperations.length > 0
    && (operations.length > 1 || accountOperations[0].index !== 0 || !DIRECT_OPERATION.test(value) || /\b(and|also|then|but)\b/i.test(value));
}

function identityQuery(value) {
  const query = value.trim().replace(/\s+please[.!?]?$/i, "");
  // An initial command never imports credentials into a lookup or draft.
  if (CREDENTIAL_TEXT.test(query) || /https?:\/\//i.test(query)) return "";
  const emails = query.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi);
  if (emails?.length === 1 && emails[0].length <= 80) return emails[0];
  return /^[\p{L}\p{M} .'-]{2,80}$/u.test(query) ? query : "";
}

// Shared by the client privacy boundary and server intent routing. Commands
// select a protected workflow; they never execute an account mutation.
export function staffCommand(text) {
  let value = typeof text === "string" ? text.trim() : "";
  while (POLITE_PREFIX.test(value)) value = value.replace(POLITE_PREFIX, "").trim();
  if (!value) return null;
  if (requiresPrivateClarification(value)) return { kind: "choose" };
  if (/^(?:(?:manage|show|open)\s+)?staff(?:\s+management)?[.!?]?$/i.test(value)) return { kind: "choose" };

  const search = /^(?:find|show|search(?: for)?|look up)\s+(?:staff|employee|team member)\s+(.+)$/i.exec(value);
  if (search) return { kind: "edit", query: identityQuery(search[1]) };

  if (/^(?:reset|change|update)\b.*\bpassword\b|^password\s+reset\b/i.test(value)) return { kind: "choose" };
  const operation = DIRECT_OPERATION.exec(value);
  if (operation) {
    const [, verb, subject] = operation;
    if (nonStaffSubject(subject)) return null;
    if (/^(register|add|invite)$/i.test(verb)) return { kind: "register" };
    if (/^(edit|update|change)$/i.test(verb)) return { kind: "edit", query: identityQuery(subject.replace(/^(?:staff|employee)(?:\s+member)?\s*/i, "")) };
    return { kind: "choose" };
  }
  if (/\b(staff|employee|employees|team members?|password reset|reset password)\b/i.test(value) && !/\b(forecast|suggest|recommend|required|need)\b/i.test(value)) return { kind: "choose" };
  return null;
}


// #81 P5: the structured steps of chat registration and edit. Every value is collected in a secure field and
// sent to the staff service; none of it enters the chat transcript or reaches the AI model.
// Rules mirror backend/app/services/staff_profile_validation.py; the server stays authoritative.

const text = (key, label, extra = {}) => ({ key, label, kind: "text", maxLength: 200, ...extra });

export const STAFF_STEPS = [
  { key: "email", label: "Email", kind: "email", maxLength: 254, registerOnly: true },
  text("given_name", "Given name", { maxLength: 100 }),
  text("family_name", "Family name", { maxLength: 100 }),
  { key: "staff_role_id", label: "Job role", kind: "role" },
  text("date_of_birth", "Date of birth", { kind: "date", maxLength: 10, hint: "Use the format YYYY-MM-DD.", sensitive: true }),
  text("passport_number", "Passport number", { maxLength: 24, hint: "5 to 20 letters and digits.", sensitive: true }),
  text("address_line1", "Address line 1", { sensitive: true }),
  text("address_line2", "Address line 2 (optional)", { optional: true, sensitive: true }),
  text("city", "Town or city", { maxLength: 100, sensitive: true }),
  text("postcode", "Postcode", { maxLength: 20, sensitive: true }),
  text("country", "Country code (optional)", { optional: true, maxLength: 2, hint: "A 2-letter code. Leave it out for GB." }),
  text("start_date", "Start date", { kind: "date", maxLength: 10, hint: "Use the format YYYY-MM-DD." }),
  { key: "salary_type", label: "Salary type", kind: "choice", options: [["hourly", "Hourly"], ["fixed", "Fixed annual"]] },
  text("salary_amount", "Salary amount", { kind: "amount", maxLength: 12, hint: "The hourly rate or the annual salary, with at most 2 decimals.", sensitive: true }),
  text("probation_months", "Probation (months)", { kind: "number", maxLength: 2, hint: "Whole months from 0 to 12." }),
];

export const STAFF_FIELDS = Object.fromEntries(STAFF_STEPS.map((step) => [step.key, step.label.replace(/ \(optional\)$/, "")]));
export const stepFor = (key) => STAFF_STEPS.find((step) => step.key === key) || null;
export const editableSteps = (kind) => STAFF_STEPS.filter((step) => kind === "register" || !step.registerOnly);

// The next mandatory field a registration still needs; optional fields count as answered once saved
// (an explicit skip saves an empty value). Edits never prompt: the manager chooses what to change.
export function nextStaffField(action) {
  if (action?.kind !== "register") return null;
  const draft = action.draft || {};
  return STAFF_STEPS.find((step) => !Object.hasOwn(draft, step.key))?.key || null;
}

const DOCUMENT_LABELS = { passport: "Passport", right_to_work: "Right to work", tax_number: "Tax document", cv: "CV", employment_contract: "Signed contract" };
export const documentLabel = (type) => DOCUMENT_LABELS[type] || type;

const ACCESS = { staff: "Staff", supervisor: "Supervisor", manager: "Management" };
const SALARY = { hourly: "Hourly", fixed: "Fixed annual" };
const ROWS = [
  ["id", "Account"], ["full_name", "Name"], ["given_name", "Given name"], ["family_name", "Family name"], ["email", "Email"],
  ["staff_role_name", "Job role"], ["role", "System access"], ["date_of_birth", "Date of birth"], ["passport_number", "Passport"],
  ["address_line1", "Address line 1"], ["address_line2", "Address line 2"], ["city", "Town or city"], ["postcode", "Postcode"],
  ["country", "Country"], ["start_date", "Start date"], ["salary_type", "Salary type"], ["salary_amount", "Salary amount"],
  ["probation_months", "Probation (months)"], ["status", "Status"],
];

// Label and text for each value present in a draft, review or receipt object. The server has already masked
// the passport; nothing here reveals more than the server returned.
export function snapshotRows(value, roles = []) {
  if (!value) return [];
  const source = { ...value };
  if (source.staff_role_name == null && source.staff_role_id != null) source.staff_role_name = roles.find((role) => role.id === source.staff_role_id)?.role_name;
  return ROWS.filter(([key]) => source[key] != null && source[key] !== "").map(([key, label]) => {
    let shown = source[key];
    if (key === "role") shown = ACCESS[shown] || shown;
    if (key === "salary_type") shown = SALARY[shown] || shown;
    if (key === "status") shown = shown === "invited" ? "Pending until documents are stored" : shown;
    return [label, String(shown)];
  });
}
