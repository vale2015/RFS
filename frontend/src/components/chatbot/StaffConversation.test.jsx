import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import StaffConversation from "./StaffConversation";

// Synthetic data only. The fake server mirrors the P5 service contract: masked passport, pending documents,
// review needs the four required documents, and Confirm returns a receipt.
vi.setConfig({ testTimeout: 30000 });
const ROLES = [
  { id: 3, role_name: "Waiter", branch: "Front of house", area: "Restaurant", access_level: "staff" },
  { id: 5, role_name: "Owner", branch: "Management", area: null, access_level: "manager" },
];
const member = { id: 42, full_name: "Alex Example", email: "alex@example.test", role: "staff", staff_role_id: 3, staff_role_name: "Waiter", status: "active" };
const REQUIRED = ["passport", "right_to_work", "tax_number", "cv"];
const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const PASSPORT = "TEST12345";
let action;
let failConfirm;
let failPatch;
let failUpload;

const withDocs = (value) => {
  const types = (value.documents || []).map((d) => d.doc_type);
  return { ...value, missing_documents: value.kind === "register" ? REQUIRED.filter((t) => !types.includes(t)) : [] };
};

beforeEach(() => {
  sessionStorage.clear();
  action = null; failConfirm = null; failPatch = null; failUpload = null;
  vi.stubGlobal("fetch", vi.fn(async (url, options = {}) => {
    const method = options.method || "GET";
    const isForm = options.body instanceof FormData;
    const body = options.body && !isForm ? JSON.parse(options.body) : null;
    if (url.endsWith("/roles")) return response({ roles: ROLES });
    if (url.endsWith("/current")) return response({ action: ["draft", "review"].includes(action?.state) ? withDocs(action) : null });
    if (url.includes("chat-lookup")) return response({ matches: [member, { ...member, id: 43, email: "alex.other@example.test" }] });
    if (url.endsWith("/42")) return response({ staff: member });
    if (url.endsWith("/chat-actions") && method === "POST") { action = { id: "draft-id", revision: 1, state: "draft", kind: body.kind, target_user_id: body.target_user_id, draft: {}, documents: [] }; return response({ action: withDocs(action) }); }
    if (url.endsWith("/documents") && method === "POST") {
      if (failUpload) return response({ error: { message: "Use a PDF, JPEG or PNG file." } }, 400);
      action = { ...action, state: "draft", revision: action.revision + 1, after: null, documents: [...action.documents.filter((d) => d.doc_type !== options.body.get("doc_type")), { id: `doc-${action.documents.length}`, doc_type: options.body.get("doc_type"), state: "pending", size_bytes: 12 }] };
      return response({ action: withDocs(action) }, 201);
    }
    if (method === "PATCH") {
      if (failPatch) return response({ error: { message: "Enter a valid email address." } }, failPatch);
      const patch = { ...body };
      if (Object.hasOwn(patch, "address_line2") && !patch.address_line2) patch.address_line2 = null;
      if (Object.hasOwn(patch, "country") && !patch.country) patch.country = "GB";
      if (patch.passport_number) patch.passport_number = `****${patch.passport_number.slice(-3)}`;
      action = { ...action, draft: { ...action.draft, ...patch }, revision: action.revision + 1, state: "draft", after: null };
      return response({ action: withDocs(action) });
    }
    if (url.endsWith("/review")) {
      if (action.kind === "register" && withDocs(action).missing_documents.length) return response({ error: { message: "Check the highlighted fields.", fields: { documents: "Upload the required documents first." } } }, 400);
      const role = ROLES.find((r) => r.id === action.draft.staff_role_id);
      action = { ...action, state: "review", revision: action.revision + 1, before: action.kind === "edit" ? member : null,
        after: action.kind === "edit" ? { ...member, ...action.draft } : { ...action.draft, full_name: `${action.draft.given_name} ${action.draft.family_name}`, staff_role_name: role?.role_name, role: role?.access_level, status: "active" } };
      return response({ action: withDocs(action) });
    }
    if (url.endsWith("/confirm")) {
      if (failConfirm === 409 || failConfirm === 403) return response({ error: { message: "This draft changed or expired." } }, failConfirm);
      const staff = { id: 42, full_name: action.after.full_name, email: action.after.email ?? member.email, role: action.after.role, staff_role_name: action.after.staff_role_name, status: "active" };
      action = { ...action, state: "completed", result: staff };
      if (failConfirm === "lost") throw new TypeError("connection lost");
      return response({ staff, replayed: false });
    }
    if (method === "DELETE") { action = null; return response({ cancelled: true }); }
    return response({ action: withDocs(action) });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const pdf = (name = "scan.pdf") => new File(["%PDF-1.4 test"], name, { type: "application/pdf" });

async function answer(user, label, value) {
  await user.type(await screen.findByRole("textbox", { name: label }), value);
  await user.click(screen.getByRole("button", { name: "Continue" }));
}
async function walkFields(user, { role = "Waiter", salary = "Hourly" } = {}) {
  await answer(user, "Email", "alex@example.test");
  await answer(user, "Given name", "Alex");
  await answer(user, "Family name", "Example");
  await user.click(await screen.findByRole("button", { name: role, exact: true }));
  await answer(user, "Date of birth", "1990-04-12");
  await answer(user, "Passport number", PASSPORT);
  await answer(user, "Address line 1", "1 Test Street");
  await user.click(await screen.findByRole("button", { name: "Skip" }));
  await answer(user, "Town or city", "Testville");
  await answer(user, "Postcode", "SW1A 1AA");
  await user.click(await screen.findByRole("button", { name: "Skip" }));
  await answer(user, "Start date", "2026-12-14");
  if (role !== "Owner") await user.click(await screen.findByRole("button", { name: salary, exact: true }));
  else await user.click(await screen.findByRole("button", { name: "Fixed annual", exact: true }));
  await answer(user, "Salary amount", "14.50");
  await answer(user, "Probation (months)", "3");
}
async function uploadAll(user, types = REQUIRED) {
  const labels = { passport: "Passport", right_to_work: "Right to work", tax_number: "Tax document", cv: "CV" };
  for (const type of types) {
    await user.upload(await screen.findByLabelText(`Upload ${labels[type]}`), pdf());
    await screen.findByText("Document uploaded.");
  }
}
async function registerToReview() {
  // Long walk through every structured step; the callers set a generous timeout through the test options.
  const user = userEvent.setup();
  render(<StaffConversation command={{ kind: "register" }} actorId={7} onExit={vi.fn()} onOtherControls={vi.fn()} />);
  await walkFields(user);
  const review = await screen.findByRole("button", { name: "Review change" });
  expect(review).toBeDisabled();
  await uploadAll(user);
  await waitFor(() => expect(screen.getByRole("button", { name: "Review change" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Review change" }));
  await screen.findByLabelText("Password", { exact: true });
  return user;
}

test("registers entirely in chat: structured steps, four documents, masked review, explicit confirm", { timeout: 30000 }, async () => {
  const user = await registerToReview();
  expect(screen.getByRole("heading", { name: "Account details" })).toBeInTheDocument();
  expect(screen.getByText("****345")).toBeInTheDocument();
  expect(screen.getByText("Alex Example")).toBeInTheDocument();
  expect(screen.getByText("Signed contract: outstanding. It can be added later and does not delay activation.")).toBeInTheDocument();
  expect(document.body.textContent).not.toContain(PASSPORT);
  expect(screen.queryByRole("button", { name: /Download/ })).not.toBeInTheDocument();
  const password = screen.getByLabelText("Password", { exact: true });
  await waitFor(() => expect(password).toHaveFocus());
  expect(screen.getByRole("button", { name: "Create staff account" })).toBeDisabled();
  await user.type(password, "a secure password");
  await user.type(screen.getByLabelText("Confirm password"), "a secure password");
  expect(fetch.mock.calls.some(([, opts]) => typeof opts.body === "string" && opts.body.includes("password"))).toBe(false);
  expect(sessionStorage.getItem("rfs-staff-action:7")).not.toMatch(/Alex|example|password|TEST/);
  await user.click(screen.getByRole("button", { name: "Create staff account" }));
  await screen.findByText("The account change is confirmed and verified.");
  const writes = fetch.mock.calls.filter(([url]) => url.endsWith("/confirm"));
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0][1].body)).toEqual({ confirm: true, revision: action.revision, password: "a secure password", password_confirmation: "a secure password" });
  expect(screen.queryByLabelText("Password", { exact: true })).not.toBeInTheDocument();
  // Every personal value went to the secure staff API only, never to the chat endpoint.
  expect(fetch.mock.calls.every(([url]) => url.startsWith("/api/backend/staff"))).toBe(true);
  const uploads = fetch.mock.calls.filter(([url, opts]) => url.endsWith("/documents") && opts.method === "POST");
  expect(uploads).toHaveLength(4);
});

test("each mandatory field is asked in order and documents are required before review", { timeout: 30000 }, async () => {
  const user = userEvent.setup();
  render(<StaffConversation command={{ kind: "register" }} actorId={7} onExit={vi.fn()} />);
  await screen.findByRole("textbox", { name: "Email" });
  await walkFields(user);
  const patches = fetch.mock.calls.filter(([, opts]) => opts.method === "PATCH").map(([, opts]) => Object.keys(JSON.parse(opts.body))[0]);
  expect(patches).toEqual(["email", "given_name", "family_name", "staff_role_id", "date_of_birth", "passport_number", "address_line1", "address_line2", "city", "postcode", "country", "start_date", "salary_type", "salary_amount", "probation_months"]);
  expect(await screen.findByText(/Still needed before review: Passport, Right to work, Tax document, CV\./)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Review change" })).toBeDisabled();
  await uploadAll(user, ["passport", "cv"]);
  expect(screen.getByText(/Still needed before review: Right to work, Tax document\./)).toBeInTheDocument();
});

test("a Management role offers only a fixed salary", { timeout: 30000 }, async () => {
  const user = userEvent.setup();
  render(<StaffConversation command={{ kind: "register" }} actorId={7} onExit={vi.fn()} />);
  await walkFields(user, { role: "Owner" });
  await screen.findByRole("button", { name: "Review change" });
  expect(action.draft.salary_type).toBe("fixed");
});

test("client validation keeps the manager on the same field without a request", async () => {
  const user = userEvent.setup();
  render(<StaffConversation command={{ kind: "register" }} actorId={7} onExit={vi.fn()} />);
  await answer(user, "Email", "not-an-email");
  expect(await screen.findByRole("alert")).toHaveTextContent("valid email");
  expect(screen.getByRole("textbox", { name: "Email" })).toHaveValue("not-an-email");
  expect(fetch.mock.calls.some(([, opts]) => opts.method === "PATCH")).toBe(false);
});

test("a rejected upload shows the reason on its row and keeps the review blocked", { timeout: 30000 }, async () => {
  const user = userEvent.setup();
  render(<StaffConversation command={{ kind: "register" }} actorId={7} onExit={vi.fn()} />);
  await walkFields(user);
  failUpload = true;
  await user.upload(await screen.findByLabelText("Upload Passport"), pdf());
  expect(await screen.findByText("Use a PDF, JPEG or PNG file.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Review change" })).toBeDisabled();
});

test("edit matches require an exact account selection and show masked before/after with a document option", async () => {
  const user = userEvent.setup();
  render(<StaffConversation command={{ kind: "edit", query: "Alex" }} actorId={7} onExit={vi.fn()} />);
  await screen.findByRole("button", { name: /alex.other@example.test/ });
  await waitFor(() => expect(screen.getByRole("button", { name: /alex@example.test/ })).toHaveFocus());
  expect(fetch.mock.calls.some(([url, opts]) => url.endsWith("/chat-actions") && opts.method === "POST")).toBe(false);
  await user.click(screen.getByRole("button", { name: /alex@example.test/ }));
  await waitFor(() => expect(screen.getByText("Edit details")).toHaveFocus());
  expect(screen.getByRole("heading", { name: "Documents" })).toBeInTheDocument();
  await user.click(screen.getByText("Edit details"));
  expect(screen.queryByRole("button", { name: "Change email" })).not.toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Change town or city" }));
  await user.type(screen.getByRole("textbox", { name: "Town or city" }), "Newtown");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await user.click(await screen.findByRole("button", { name: "Review change" }));
  await screen.findByRole("heading", { name: "After" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save account changes" })).toHaveFocus());
  expect(screen.getByText("Newtown")).toBeInTheDocument();
  expect(screen.queryByLabelText("Password", { exact: true })).not.toBeInTheDocument();
  expect(fetch.mock.calls.some(([url]) => url.endsWith("/confirm"))).toBe(false);
});

test("stale confirmation clears passwords and blocks retry until authoritative reload", async () => {
  const user = await registerToReview(); failConfirm = 409;
  await user.type(screen.getByLabelText("Password", { exact: true }), "a secure password");
  await user.type(screen.getByLabelText("Confirm password"), "a secure password");
  await user.click(screen.getByRole("button", { name: "Create staff account" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("changed or expired");
  expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("");
  expect(screen.getByRole("button", { name: "Create staff account" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Reload draft" }));
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/confirm"))).toHaveLength(1);
});

test("lost confirmation response resolves the saved receipt without password replay", async () => {
  const user = await registerToReview(); failConfirm = "lost";
  await user.type(screen.getByLabelText("Password", { exact: true }), "a secure password");
  await user.type(screen.getByLabelText("Confirm password"), "a secure password");
  await user.click(screen.getByRole("button", { name: "Create staff account" }));
  await screen.findByText("The account change is confirmed and verified.");
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/confirm"))).toHaveLength(1);
});

test("cancel deletes only the draft and never confirms", async () => {
  const user = userEvent.setup(); const exit = vi.fn();
  render(<StaffConversation command={{ kind: "register" }} actorId={7} onExit={exit} />);
  await answer(user, "Email", "alex@example.test");
  await screen.findByRole("textbox", { name: "Given name" });
  await user.click(screen.getByRole("button", { name: "Cancel staff change" }));
  await waitFor(() => expect(exit).toHaveBeenCalledOnce());
  expect(fetch.mock.calls.filter(([, options]) => options.method === "DELETE")).toHaveLength(1);
  expect(fetch.mock.calls.some(([url]) => url.endsWith("/confirm"))).toBe(false);
  expect(sessionStorage.getItem("rfs-staff-action:7")).toBeNull();
});

test("a server validation error keeps the typed value on the same field", async () => {
  const user = userEvent.setup();
  render(<StaffConversation command={{ kind: "register" }} actorId={7} onExit={vi.fn()} />);
  await screen.findByRole("textbox", { name: "Email" });
  failPatch = 400;
  await answer(user, "Email", "alex@example.test");
  expect(await screen.findByRole("alert")).toHaveTextContent("valid email");
  expect(screen.getByRole("textbox", { name: "Email" })).toHaveValue("alex@example.test");
});

test("manager denial never reports success", async () => {
  const user = await registerToReview(); failConfirm = 403;
  await user.type(screen.getByLabelText("Password", { exact: true }), "a secure password");
  await user.type(screen.getByLabelText("Confirm password"), "a secure password");
  await user.click(screen.getByRole("button", { name: "Create staff account" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Manager permission is required");
  expect(screen.queryByText("The account change is confirmed and verified.")).not.toBeInTheDocument();
});

test("a completed receipt is recovered from a per-actor ID pointer without another write", async () => {
  action = { id: "receipt-id", kind: "register", state: "completed", result: member, revision: 6 };
  sessionStorage.setItem("rfs-staff-action:7", JSON.stringify({ id: "receipt-id", revision: 6 }));
  render(<StaffConversation command={{ kind: "register" }} actorId={7} onExit={vi.fn()} />);
  await screen.findByText("The account change is confirmed and verified.");
  await waitFor(() => expect(screen.getByRole("button", { name: "Finish" })).toHaveFocus());
  expect(screen.getByText("alex@example.test")).toBeInTheDocument();
  expect(fetch.mock.calls.every(([, options]) => (options.method || "GET") === "GET")).toBe(true);
});

test("private choices receive focus and Edit moves focus into the new prompt without trapping Tab", async () => {
  const user = userEvent.setup();
  render(<><StaffConversation command={{ kind: "choose" }} actorId={7} onExit={vi.fn()} /><button type="button">Outside conversation</button></>);
  const register = await screen.findByRole("button", { name: "Register a staff member" });
  await waitFor(() => expect(register).toHaveFocus());
  await user.tab();
  expect(screen.getByRole("button", { name: "Edit a staff member" })).toHaveFocus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.getByRole("textbox", { name: /Whose account should I edit/ })).toHaveFocus());
  await user.tab();
  expect(screen.getByRole("button", { name: "Cancel staff change" })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole("button", { name: "Other staff controls" })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole("button", { name: "Outside conversation" })).toHaveFocus();
});

test("password feedback covers missing, short, whitespace and mismatch with optional visibility", async () => {
  const user = await registerToReview();
  const password = screen.getByLabelText("Password", { exact: true });
  const confirmation = screen.getByLabelText("Confirm password");
  const submit = screen.getByRole("button", { name: "Create staff account" });
  expect(screen.getByText("Enter a password.")).toHaveAttribute("aria-live", "polite");
  expect(password).toHaveAttribute("aria-invalid", "true");
  await user.type(password, "short");
  expect(screen.getByText("Password needs at least 12 characters.")).toBeInTheDocument();
  await user.clear(password); await user.type(password, "            ");
  expect(screen.getByText("Password cannot contain only whitespace.")).toBeInTheDocument();
  await user.clear(password); await user.type(password, "a secure password");
  expect(screen.getByText("Enter the password again to confirm it.")).toBeInTheDocument();
  await user.type(confirmation, "a secure passwor");
  expect(screen.getByText("Passwords do not match.")).toBeInTheDocument();
  await user.type(confirmation, "d");
  expect(submit).toBeEnabled();
  await user.click(screen.getByRole("checkbox", { name: "Show passwords" }));
  expect(password).toHaveAttribute("type", "text");
  await user.click(screen.getByRole("checkbox", { name: "Show passwords" }));
  expect(password).toHaveAttribute("type", "password");
});

test("correcting review clears passwords and returns to a visible field", async () => {
  const user = await registerToReview();
  await user.type(screen.getByLabelText("Password", { exact: true }), "a secure password");
  await user.type(screen.getByLabelText("Confirm password"), "a secure password");
  await user.click(screen.getByText("Edit details"));
  await user.click(screen.getByRole("button", { name: "Change given name" }));
  const name = screen.getByRole("textbox", { name: "Given name" });
  await waitFor(() => expect(name).toHaveFocus());
  expect(screen.queryByLabelText("Password", { exact: true })).not.toBeInTheDocument();
  await user.type(name, "Alexa"); await user.click(screen.getByRole("button", { name: "Continue" }));
  await user.click(await screen.findByRole("button", { name: "Review change" }));
  expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("");
  expect(screen.getByRole("button", { name: "Create staff account" })).toBeDisabled();
});

test("restored registration uses authoritative review values and fresh password capture", async () => {
  action = { id: "draft-id", kind: "register", state: "review", revision: 6, documents: [], draft: { given_name: "Old", family_name: "Draft" }, after: { ...member, status: "active" } };
  render(<StaffConversation command={{ kind: "choose" }} actorId={7} onExit={vi.fn()} />);
  await screen.findByRole("heading", { name: "Account details" });
  expect(screen.getAllByText("Alex Example")).toHaveLength(1);
  expect(screen.queryByText("Old")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("");
  expect(fetch.mock.calls.every(([, options]) => (options.method || "GET") === "GET")).toBe(true);
});

test("the draft state is reported so the chat guard knows a staff draft is active", async () => {
  const user = userEvent.setup(); const onDraftChange = vi.fn();
  render(<StaffConversation command={{ kind: "register" }} actorId={7} onExit={vi.fn()} onDraftChange={onDraftChange} />);
  await screen.findByRole("textbox", { name: "Email" });
  await waitFor(() => expect(onDraftChange).toHaveBeenLastCalledWith(true));
  await user.click(screen.getByRole("button", { name: "Cancel staff change" }));
  await waitFor(() => expect(onDraftChange).toHaveBeenLastCalledWith(false));
  expect(within(document.body).queryByText(PASSPORT)).toBeNull();
});
