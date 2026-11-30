import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import StaffManagement from "./StaffManagement";
import useStaff from "@/hooks/useStaff";
import useSession from "@/hooks/useSession";

vi.mock("@/hooks/useStaff", () => ({ default: vi.fn() }));
vi.mock("@/hooks/useSession", () => ({ default: vi.fn() }));

const MANAGER = { permissions: ["manage_staff_accounts", "view_staff_sensitive_data", "manage_staff_documents"] };
const roles = [
  { id: 1, role_name: "Head Chef", branch: "Kitchen", area: "Kitchen", department: "Kitchen", access_level: "staff" },
  { id: 2, role_name: "Waiter", branch: "Front of house", area: "Floor", department: "Front of house", access_level: "staff" },
  { id: 3, role_name: "General Manager", branch: "Management", area: "Management", department: "Management", access_level: "manager" },
];
const member = { id: 3, full_name: "Alex Example", email: "alex@example.com", role: "staff", status: "active", staff_role_name: null, staff_role_id: 1, profile_incomplete: false, contract_outstanding: false };
const detail = { id: 3, full_name: "Alex Example", status: "active", staff_role_id: 1, row_version: "2026-11-30T10:00:00+00:00", profile: { given_name: "Alex", family_name: "Example", passport_number: "****123", date_of_birth: "**/**/****", start_date: "2026-01-05", salary_type: "hourly", probation_months: 3, country: "GB", salary_amount: "[hidden]" } };
let api;
const file = (name, type = "application/pdf") => new File(["x"], name, { type });

beforeEach(() => {
  api = {
    staff: [member], roles, loading: false, error: "", refresh: vi.fn(),
    register: vi.fn().mockResolvedValue({ staff: { id: 9, status: "invited" } }), update: vi.fn().mockResolvedValue({}), completeProfile: vi.fn().mockResolvedValue({}), status: vi.fn().mockResolvedValue({}),
    reset: vi.fn().mockResolvedValue({ reset_link: "https://example.test/reset", expires_at: "2026-11-01T12:00:00Z" }),
    documents: {
      detail: vi.fn().mockResolvedValue({ staff: detail }), list: vi.fn().mockResolvedValue({ documents: [] }),
      upload: vi.fn().mockResolvedValue({ document: {}, account_activated: false }), signedUrl: vi.fn(),
      revealSensitive: vi.fn().mockResolvedValue({ fields: { passport_number: "P1234567", date_of_birth: "1990-02-03", address_line1: "1 High St", address_line2: null, city: "Leeds", postcode: "LS1 4AB", salary_amount: "12.50" } }),
    },
  };
  useStaff.mockReturnValue(api);
  useSession.mockReturnValue({ user: MANAGER });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function fillRegistration(user) {
  // Direct change events keep this fast: typing 200+ characters one key at a time took over 3 seconds per test.
  const type = async (label, value) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); };
  await type("Given name", "Jamie"); await type("Family name", "Example");
  await type("Date of birth", "1990-02-03"); await type("Passport number", "P1234567");
  await type("Address line 1", "1 High St"); await type("Town or city", "Leeds"); await type("Postcode", "LS1 4AB");
  await user.selectOptions(screen.getByLabelText("Job role"), "2");
  await type("Start date", "2026-12-01"); await type("Hourly rate (£)", "12.50"); await type("Probation (months)", "3");
  await type("Email", "jamie@example.com"); await type("Initial password", "a-long-private-password"); await type("Confirm password", "a-long-private-password");
}
const attach = async (user, names) => { for (const name of names) await user.upload(screen.getByLabelText(new RegExp(`^Upload ${name}`)), file(`${name}.pdf`)); };
const openRegister = async (user) => { render(<StaffManagement />); await user.click(screen.getByRole("button", { name: "Register staff member" })); };

test("registration form groups fields as Personal, Employment and Documents", async () => {
  const user = userEvent.setup();
  await openRegister(user);
  for (const name of ["Personal", "Employment", "Documents"]) expect(screen.getByRole("group", { name })).toBeInTheDocument();
});

test("job role picker is grouped by branch and area and system access is read-only", async () => {
  const user = userEvent.setup();
  await openRegister(user);
  const picker = screen.getByLabelText("Job role");
  expect(within(picker).getByRole("group", { name: "Kitchen" })).toBeInTheDocument();
  expect(within(picker).getByRole("group", { name: "Front of house · Floor" })).toBeInTheDocument();
  await user.selectOptions(picker, "3");
  expect(screen.getByText("Management", { selector: ".staff-readonly" })).toBeInTheDocument();
  expect(screen.queryByRole("combobox", { name: "System access" })).not.toBeInTheDocument();
});

test("Management salary is locked to fixed", async () => {
  const user = userEvent.setup();
  await openRegister(user);
  await user.selectOptions(screen.getByLabelText("Job role"), "3");
  const salary = screen.getByLabelText("Salary type");
  expect(salary).toBeDisabled();
  expect(salary).toHaveValue("fixed");
  expect(screen.getByLabelText("Annual salary (£)")).toBeInTheDocument();
});

test("submission is blocked and every empty mandatory field is flagged", async () => {
  const user = userEvent.setup();
  await openRegister(user);
  await user.click(screen.getByRole("button", { name: "Review registration" }));
  for (const message of ["Enter a given name.", "Enter a family name.", "Enter a date of birth as YYYY-MM-DD.", "Use 5 to 20 letters and digits.", "Enter the first address line.", "Enter a town or city.", "Enter a valid postcode.", "Choose a job role.", "Enter a start date as YYYY-MM-DD.", "Enter an amount greater than zero, with at most 2 decimals.", "Enter whole months from 0 to 12."]) {
    expect(screen.getByText(message)).toBeInTheDocument();
  }
  expect(screen.getAllByText("Upload this required document.")).toHaveLength(4);
  expect(api.register).not.toHaveBeenCalled();
});

test("registration cannot be reviewed until all four required documents are chosen", async () => {
  const user = userEvent.setup();
  await openRegister(user);
  await fillRegistration(user);
  await attach(user, ["Passport", "Right to work", "Tax document"]);
  await user.click(screen.getByRole("button", { name: "Review registration" }));
  expect(screen.getByText("Upload this required document.")).toBeInTheDocument();
  expect(api.register).not.toHaveBeenCalled();
});

test("registration reviews a masked passport, then creates the account and uploads each document", async () => {
  const user = userEvent.setup();
  await openRegister(user);
  await fillRegistration(user);
  await attach(user, ["Passport", "Right to work", "Tax document", "CV"]);
  await user.click(screen.getByRole("button", { name: "Review registration" }));
  expect(api.register).not.toHaveBeenCalled();
  expect(screen.getByText(/jamie@example.com/)).toBeInTheDocument();
  expect(screen.getByText("****567")).toBeInTheDocument();
  expect(screen.queryByText(/P1234567/)).not.toBeInTheDocument();
  expect(screen.getByText(/Signed contract outstanding/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Confirm registration" }));
  expect(api.register).toHaveBeenCalledTimes(1);
  expect(api.register.mock.calls[0][0]).toEqual({
    email: "jamie@example.com", password: "a-long-private-password", password_confirmation: "a-long-private-password", staff_role_id: 2,
    given_name: "Jamie", family_name: "Example", date_of_birth: "1990-02-03", passport_number: "P1234567", address_line1: "1 High St",
    city: "Leeds", postcode: "LS1 4AB", country: "GB", start_date: "2026-12-01", salary_type: "hourly", salary_amount: "12.50", probation_months: 3,
  });
  expect(api.documents.upload.mock.calls.map((call) => [call[0], call[1]])).toEqual([[9, "passport"], [9, "right_to_work"], [9, "tax_number"], [9, "cv"]]);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("a failed upload keeps the account pending and the dialog open on the live documents panel", async () => {
  const user = userEvent.setup();
  api.documents.upload.mockRejectedValueOnce(new Error("Upload failed.")).mockResolvedValue({ document: {}, account_activated: false });
  await openRegister(user);
  await fillRegistration(user);
  await attach(user, ["Passport", "Right to work", "Tax document", "CV"]);
  await user.click(screen.getByRole("button", { name: "Review registration" }));
  await user.click(screen.getByRole("button", { name: "Confirm registration" }));
  expect(await screen.findByText(/did not upload: Passport/)).toBeInTheDocument();
  expect(screen.getByText(/Pending account/)).toBeInTheDocument();
  expect(api.register).toHaveBeenCalledTimes(1);
});

test("non-Management roles see no sensitive field, document control or registration button", async () => {
  useSession.mockReturnValue({ user: { permissions: ["manage_staff_accounts"] } });
  const user = userEvent.setup();
  render(<StaffManagement />);
  expect(screen.queryByRole("button", { name: "Register staff member" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await screen.findByLabelText("Given name");
  for (const label of ["Date of birth", "Passport number", "Address line 1", "Postcode", "Hourly rate (£)"]) expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Reveal sensitive details" })).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Documents" })).not.toBeInTheDocument();
  expect(screen.queryByText(/Passport on file/)).not.toBeInTheDocument();
});

test("the staff table flags incomplete profiles, outstanding contracts and pending accounts", () => {
  api.staff = [{ ...member, id: 4, full_name: "Pat Pending", status: "invited", profile_incomplete: true, contract_outstanding: true }, { ...member, id: 5, full_name: "Dee Done", contract_outstanding: true }];
  render(<StaffManagement />);
  expect(screen.getByText("Pending (invited)")).toBeInTheDocument();
  expect(screen.getByText("Incomplete profile")).toBeInTheDocument();
  expect(screen.getAllByText("Contract outstanding")).toHaveLength(2);
});

test("edit shows masked values, reveals them through an audited request and sends only changed fields with the version", async () => {
  const user = userEvent.setup();
  render(<StaffManagement />);
  await user.click(screen.getByRole("button", { name: "Edit" }));
  expect(await screen.findByText("****123")).toBeInTheDocument();
  expect(screen.getByLabelText("Passport number")).toHaveValue("");
  await user.click(screen.getByRole("button", { name: "Reveal sensitive details" }));
  expect(api.documents.revealSensitive).toHaveBeenCalledWith(3, expect.arrayContaining(["passport_number", "date_of_birth"]));
  await screen.findByText(/Revealed for/);
  expect(screen.getByLabelText("Passport number")).toHaveValue("P1234567");
  await user.clear(screen.getByLabelText("Probation (months)"));
  await user.type(screen.getByLabelText("Probation (months)"), "6");
  await user.click(screen.getByRole("button", { name: "Review changes" }));
  expect(api.update).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Confirm changes" }));
  expect(api.update).toHaveBeenCalledWith(3, { expected_updated_at: "2026-11-30T10:00:00+00:00", probation_months: 6 });
});

test("edit refuses a save with no changes and offers a reload after a stale version", async () => {
  const user = userEvent.setup();
  api.update.mockRejectedValue(Object.assign(new Error("This account changed since review."), { status: 409, code: "STALE_STAFF_EDIT" }));
  render(<StaffManagement />);
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await screen.findByLabelText("Given name");
  await user.click(screen.getByRole("button", { name: "Review changes" }));
  expect(screen.getByText("No changes to save.")).toBeInTheDocument();
  await user.clear(screen.getByLabelText("Probation (months)"));
  await user.type(screen.getByLabelText("Probation (months)"), "4");
  await user.click(screen.getByRole("button", { name: "Review changes" }));
  await user.click(screen.getByRole("button", { name: "Confirm changes" }));
  expect(await screen.findByRole("button", { name: "Reload latest details" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Confirm changes" })).toBeDisabled();
});

test("reload after a stale edit returns to the edit form with fresh values and never sends an empty change", async () => {
  const user = userEvent.setup();
  api.update.mockRejectedValue(Object.assign(new Error("This account changed since review."), { status: 409, code: "STALE_STAFF_EDIT" }));
  render(<StaffManagement />);
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await screen.findByLabelText("Given name");
  await user.clear(screen.getByLabelText("Probation (months)"));
  await user.type(screen.getByLabelText("Probation (months)"), "4");
  await user.click(screen.getByRole("button", { name: "Review changes" }));
  await user.click(screen.getByRole("button", { name: "Confirm changes" }));
  await screen.findByRole("button", { name: "Reload latest details" });
  api.documents.detail.mockResolvedValue({ staff: { ...detail, row_version: "2026-11-30T12:00:00+00:00", profile: { ...detail.profile, probation_months: 5 } } });
  await user.click(screen.getByRole("button", { name: "Reload latest details" }));
  // Back on the edit form (not the review screen) with the fresh value and no stale controls.
  expect(await screen.findByRole("button", { name: "Review changes" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Confirm changes" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Reload latest details" })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Probation (months)")).toHaveValue("5");
  // Nothing changed after the reload, so review is refused and no request is sent.
  await user.click(screen.getByRole("button", { name: "Review changes" }));
  expect(screen.getByText("No changes to save.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Confirm changes" })).not.toBeInTheDocument();
  expect(api.update).toHaveBeenCalledTimes(1);
});

test("password reset requires confirmation for the named account", async () => {
  const user = userEvent.setup();
  render(<StaffManagement />);
  await user.click(screen.getByRole("button", { name: "Reset password" }));
  expect(api.reset).not.toHaveBeenCalled();
  expect(screen.getByText(/Generate a one-time password-reset link for Alex Example/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Generate reset link" }));
  expect(api.reset).toHaveBeenCalledTimes(1);
});

const noProfile = { id: 3, full_name: "Alex Example", status: "active", staff_role_id: null, has_profile: false, row_version: "2026-11-30T11:00:00+00:00", profile: null };

async function openCompletion(user) {
  api.documents.detail.mockResolvedValue({ staff: noProfile });
  render(<StaffManagement />);
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await screen.findByText(/No staff profile yet/);
}
function fillCompletion() {
  const set = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  for (const [label, value] of [["Given name", "Alex"], ["Family name", "Example"], ["Date of birth", "1990-02-03"], ["Passport number", "P1234567"], ["Address line 1", "1 High St"], ["Town or city", "Leeds"], ["Postcode", "LS1 4AB"], ["Job role", "2"], ["Start date", "2026-12-01"], ["Hourly rate (£)", "12.50"], ["Probation (months)", "3"]]) set(label, value);
}

test("an account without a profile requires every mandatory field and completes through complete-profile", async () => {
  const user = userEvent.setup();
  await openCompletion(user);
  expect(screen.getByRole("heading", { name: "Complete profile for Alex Example" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Reveal sensitive details" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Review profile" }));
  for (const message of ["Enter a given name.", "Enter a family name.", "Enter a date of birth as YYYY-MM-DD.", "Use 5 to 20 letters and digits.", "Enter the first address line.", "Enter a town or city.", "Enter a valid postcode.", "Choose a job role.", "Enter a start date as YYYY-MM-DD.", "Enter an amount greater than zero, with at most 2 decimals.", "Enter whole months from 0 to 12."]) {
    expect(screen.getByText(message)).toBeInTheDocument();
  }
  expect(api.completeProfile).not.toHaveBeenCalled();
  fillCompletion();
  await user.click(screen.getByRole("button", { name: "Review profile" }));
  expect(screen.queryByText(/P1234567/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Confirm profile" }));
  expect(api.update).not.toHaveBeenCalled();
  expect(api.completeProfile).toHaveBeenCalledWith(3, {
    given_name: "Alex", family_name: "Example", date_of_birth: "1990-02-03", passport_number: "P1234567", address_line1: "1 High St", city: "Leeds", postcode: "LS1 4AB",
    country: "GB", start_date: "2026-12-01", salary_type: "hourly", salary_amount: "12.50", probation_months: 3, staff_role_id: 2, expected_updated_at: "2026-11-30T11:00:00+00:00",
  });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("only STALE_STAFF_EDIT is a stale edit; another 409 shows its message without a reload loop", async () => {
  const user = userEvent.setup();
  api.completeProfile.mockRejectedValue(Object.assign(new Error("A profile already exists for this account."), { status: 409, code: "STAFF_CONFLICT" }));
  await openCompletion(user);
  fillCompletion();
  await user.click(screen.getByRole("button", { name: "Review profile" }));
  await user.click(screen.getByRole("button", { name: "Confirm profile" }));
  expect((await screen.findAllByText(/A profile already exists/)).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Reload latest details" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Confirm profile" })).toBeEnabled();
  expect(api.documents.detail).toHaveBeenCalledTimes(1);
  api.completeProfile.mockRejectedValue(Object.assign(new Error("This account changed since review."), { status: 409, code: "STALE_STAFF_EDIT" }));
  await user.click(screen.getByRole("button", { name: "Confirm profile" }));
  expect(await screen.findByRole("button", { name: "Reload latest details" })).toBeInTheDocument();
});

test("a Management-only account cannot complete a profile without sensitive-data access", async () => {
  useSession.mockReturnValue({ user: { permissions: ["manage_staff_accounts"] } });
  const user = userEvent.setup();
  await openCompletion(user);
  await user.click(screen.getByRole("button", { name: "Review profile" }));
  expect(screen.getAllByText(/requires Management access to personal data/).length).toBeGreaterThan(0);
  expect(api.completeProfile).not.toHaveBeenCalled();
});

test("the edit dialog closes on Escape, keeps Tab inside and returns focus to the Edit button", async () => {
  const user = userEvent.setup();
  render(<StaffManagement />);
  const trigger = screen.getByRole("button", { name: "Edit" });
  await user.click(trigger);
  const dialog = await screen.findByRole("dialog");
  await screen.findByLabelText("Given name");
  expect(dialog).toContainElement(document.activeElement);
  const controls = [...dialog.querySelectorAll("button, input, select, textarea")].filter((node) => !node.disabled);
  const first = controls[0]; const last = controls[controls.length - 1];
  last.focus(); await user.tab();
  expect(first).toHaveFocus();
  await user.tab({ shift: true });
  expect(last).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

test("the registration and reset dialogs close on Escape and give focus back", async () => {
  const user = userEvent.setup();
  render(<StaffManagement />);
  const register = screen.getByRole("button", { name: "Register staff member" });
  await user.click(register);
  expect(screen.getByRole("dialog")).toContainElement(document.activeElement);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(register).toHaveFocus();
  const reset = screen.getByRole("button", { name: "Reset password" });
  await user.click(reset);
  expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(reset).toHaveFocus();
});
