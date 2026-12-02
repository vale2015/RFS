import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import PersonalDocuments from "./PersonalDocuments";
import Payslips from "./Payslips";
import StaffShifts from "./StaffShifts";
import RoleGate from "@/components/auth/RoleGate";
import useSession from "@/hooks/useSession";
import { PERMISSIONS } from "@/lib/permissions";

vi.mock("@/hooks/useSession", () => ({ default: vi.fn() }));

const staffUser = { id: 9, role: "staff", permissions: [PERMISSIONS.VIEW_OWN_DOCUMENTS, PERMISSIONS.VIEW_OWN_PAYSLIPS] };
const managerUser = { id: 1, role: "manager", permissions: Object.values(PERMISSIONS) };
const doc = { id: "d1", doc_type: "passport", state: "stored", size_bytes: 2048, uploaded_at: "2026-11-01T10:00:00Z" };
const picker = { list: vi.fn() };

beforeEach(() => { picker.list = vi.fn().mockResolvedValue({ staff: [{ id: 5, full_name: "Sample Person" }] }); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test("staff see own documents without a picker and download through the signed link", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const ownApi = { list: vi.fn().mockResolvedValue({ documents: [doc] }), signedUrl: vi.fn().mockResolvedValue({ url: "https://files.example.invalid/s", expires_in: 60 }) };
  render(<PersonalDocuments ownApi={ownApi} managerApi={{}} />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading documents");
  await userEvent.click(await screen.findByRole("button", { name: "Download Passport" }));
  expect(ownApi.signedUrl).toHaveBeenCalledWith(null, "d1");
  expect(screen.queryByLabelText("Staff member")).not.toBeInTheDocument();
});

test("documents show empty and error states", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const { unmount } = render(<PersonalDocuments ownApi={{ list: vi.fn().mockResolvedValue({ documents: [] }) }} managerApi={{}} />);
  expect(await screen.findByText("No documents are stored yet.")).toBeInTheDocument();
  unmount();
  render(<PersonalDocuments ownApi={{ list: vi.fn().mockRejectedValue(new Error("Documents unavailable.")) }} managerApi={{}} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Documents unavailable.");
});

test("a link failure is announced on the row", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const ownApi = { list: vi.fn().mockResolvedValue({ documents: [doc] }), signedUrl: vi.fn().mockRejectedValue(new Error("Document not found.")) };
  render(<PersonalDocuments ownApi={ownApi} managerApi={{}} />);
  await userEvent.click(await screen.findByRole("button", { name: "Download Passport" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Document not found.");
});

test("Management picks a staff member and uses the Management document routes", async () => {
  useSession.mockReturnValue({ user: managerUser });
  const ownApi = { list: vi.fn().mockResolvedValue({ documents: [] }), signedUrl: vi.fn() };
  const managerApi = { list: vi.fn().mockResolvedValue({ documents: [doc] }), signedUrl: vi.fn().mockResolvedValue({ url: "https://files.example.invalid/m" }) };
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ staff: [{ id: 5, full_name: "Sample Person" }] }) });
  vi.stubGlobal("fetch", fetchMock);
  render(<PersonalDocuments ownApi={ownApi} managerApi={managerApi} />);
  await userEvent.selectOptions(await screen.findByRole("option", { name: "Sample Person" }).then(() => screen.getByLabelText("Staff member")), "5");
  await waitFor(() => expect(managerApi.list).toHaveBeenCalledWith(5));
  await userEvent.click(await screen.findByRole("button", { name: "Download Passport" }));
  expect(managerApi.signedUrl).toHaveBeenCalledWith(5, "d1");
  vi.unstubAllGlobals();
});

const slips = { notice: "Demonstration payslip, not a legal document.", payslips: [{ month: "2026-11", shifts: 4, hours: "32.00", gross_pay: "480.00" }, { month: "2026-10", shifts: 2, hours: "16.00", gross_pay: null }] };

test("payslips list hours and gross pay, show the demonstration notice and download the PDF", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const blob = new Blob(["%PDF"]);
  const api = { list: vi.fn().mockResolvedValue(slips), download: vi.fn().mockResolvedValue(blob) };
  const save = vi.fn();
  render(<Payslips api={api} save={save} />);
  const row = (await screen.findByRole("row", { name: /November 2026/ }));
  expect(within(row).getByText("£480.00")).toBeInTheDocument();
  expect(within(row).getByText("32.00")).toBeInTheDocument();
  expect(screen.getByRole("note")).toHaveTextContent("Demonstration only.");
  expect(api.list).toHaveBeenCalledWith(null);
  await userEvent.click(screen.getByRole("button", { name: "Download payslip for November 2026" }));
  expect(api.download).toHaveBeenCalledWith(null, "2026-11");
  expect(save).toHaveBeenCalledWith(blob, "payslip-2026-11.pdf");
});

test("a missing pay rate shows in the list and a 409 download is announced", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const conflict = Object.assign(new Error("A pay rate has not been recorded for this person."), { status: 409 });
  const api = { list: vi.fn().mockResolvedValue(slips), download: vi.fn().mockRejectedValue(conflict) };
  render(<Payslips api={api} save={vi.fn()} />);
  expect(await screen.findByText("No pay rate recorded")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Download payslip for October 2026" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("A pay rate has not been recorded");
});

test("payslips show empty and error states", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const { unmount } = render(<Payslips api={{ list: vi.fn().mockResolvedValue({ payslips: [] }) }} />);
  expect(await screen.findByText(/No payslips yet/)).toBeInTheDocument();
  unmount();
  render(<Payslips api={{ list: vi.fn().mockRejectedValue(new Error("Payslips unavailable.")) }} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Payslips unavailable.");
});

test("Management payslips use the staff route for the chosen person", async () => {
  useSession.mockReturnValue({ user: managerUser });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ staff: [{ id: 5, full_name: "Sample Person" }] }) }));
  const api = { list: vi.fn().mockResolvedValue(slips), download: vi.fn() };
  render(<Payslips api={api} save={vi.fn()} />);
  await screen.findByRole("option", { name: "Sample Person" });
  await userEvent.selectOptions(screen.getByLabelText("Staff member"), "5");
  await waitFor(() => expect(api.list).toHaveBeenCalledWith(5));
  vi.unstubAllGlobals();
});

const overview = { from: "2026-11-01", to: "2026-11-30", currency: "GBP", staff: [
  { id: 5, name: "Hourly Person", job_role: "Waiter", branch: "Main", pay_type: "hourly", hourly_wage: "12.50", annual_salary: null, hourly_equivalent: null, total_hours: "8.00", shifts: [{ date: "2026-11-03", start: "10:00", end: "18:00", hours: "8.00" }] },
  { id: 6, name: "Salaried Person", job_role: "Chef", branch: "Main", pay_type: "fixed", hourly_wage: null, annual_salary: "41600.00", hourly_equivalent: "20.00", total_hours: "0.00", shifts: [] },
] };

test("Staff Shifts shows role, wage or salary with hourly equivalent, shifts and totals and refetches on period change", async () => {
  const api = { overview: vi.fn().mockResolvedValue(overview) };
  render(<StaffShifts api={api} initialPeriod={{ from: "2026-11-01", to: "2026-11-30" }} />);
  expect(await screen.findByRole("heading", { name: "Hourly Person" })).toBeInTheDocument();
  expect(screen.getByText("£12.50 per hour")).toBeInTheDocument();
  expect(screen.getByText(/£41600.00 a year \(£20.00 per hour equivalent\)/)).toBeInTheDocument();
  expect(screen.getByText("No shifts in this period.")).toBeInTheDocument();
  expect(screen.getByRole("table", { name: "Shifts for Hourly Person" })).toBeInTheDocument();
  expect(api.overview).toHaveBeenCalledWith("2026-11-01", "2026-11-30");
  const to = screen.getByLabelText("To");
  fireEvent.change(to, { target: { value: "2026-11-15" } });
  await waitFor(() => expect(api.overview).toHaveBeenLastCalledWith("2026-11-01", "2026-11-15"));
});

test("Staff Shifts shows error and empty states", async () => {
  const { unmount } = render(<StaffShifts api={{ overview: vi.fn().mockRejectedValue(new Error("Choose a period of at most 93 days.")) }} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("at most 93 days");
  unmount();
  render(<StaffShifts api={{ overview: vi.fn().mockResolvedValue({ staff: [] }) }} />);
  expect(await screen.findByText("No staff found for this period.")).toBeInTheDocument();
});

test("Management documents list hides superseded rows so only one Download appears", async () => {
  useSession.mockReturnValue({ user: managerUser });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ staff: [{ id: 5, full_name: "Sample Person" }] }) }));
  const old = { ...doc, id: "d0", state: "superseded" };
  const managerApi = { list: vi.fn().mockResolvedValue({ documents: [doc, old] }), signedUrl: vi.fn() };
  render(<PersonalDocuments ownApi={{ list: vi.fn().mockResolvedValue({ documents: [] }) }} managerApi={managerApi} />);
  await screen.findByRole("option", { name: "Sample Person" });
  await userEvent.selectOptions(screen.getByLabelText("Staff member"), "5");
  expect(await screen.findAllByRole("button", { name: "Download Passport" })).toHaveLength(1);
  vi.unstubAllGlobals();
});

test("switching person clears the previous person's documents and payslips", async () => {
  useSession.mockReturnValue({ user: managerUser });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ staff: [{ id: 5, full_name: "Sample Person" }, { id: 6, full_name: "Other Person" }] }) }));
  const pending = new Promise(() => {});
  const managerApi = { list: vi.fn().mockResolvedValueOnce({ documents: [doc] }).mockReturnValueOnce(pending), signedUrl: vi.fn() };
  const first = render(<PersonalDocuments ownApi={{ list: vi.fn().mockResolvedValue({ documents: [] }) }} managerApi={managerApi} />);
  await screen.findByRole("option", { name: "Other Person" });
  await userEvent.selectOptions(screen.getByLabelText("Staff member"), "5");
  await screen.findByRole("button", { name: "Download Passport" });
  await userEvent.selectOptions(screen.getByLabelText("Staff member"), "6");
  expect(screen.queryByRole("button", { name: "Download Passport" })).not.toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("Loading documents");
  first.unmount();

  const api = { list: vi.fn((id) => (id === 6 ? pending : Promise.resolve(slips))), download: vi.fn() };
  render(<Payslips api={api} save={vi.fn()} />);
  await screen.findByRole("option", { name: "Other Person" });
  await userEvent.selectOptions(screen.getByLabelText("Staff member"), "5");
  await screen.findByRole("button", { name: "Download payslip for November 2026" });
  await userEvent.selectOptions(screen.getByLabelText("Staff member"), "6");
  expect(screen.queryByRole("button", { name: /Download payslip/ })).not.toBeInTheDocument();
  vi.unstubAllGlobals();
});

test("Staff Shifts marks the invalid From and To inputs with a visible message", async () => {
  const api = { overview: vi.fn().mockRejectedValue(Object.assign(new Error("Check the highlighted fields."), { fields: { to: "Choose a period of at most 93 days." } })) };
  render(<StaffShifts api={api} initialPeriod={{ from: "2026-01-01", to: "2026-12-31" }} />);
  expect(await screen.findByText("Choose a period of at most 93 days.")).toBeVisible();
  const to = screen.getByLabelText("To");
  expect(to).toHaveAttribute("aria-invalid", "true");
  expect(to).toHaveAccessibleDescription("Choose a period of at most 93 days.");
  expect(screen.getByLabelText("From")).not.toHaveAttribute("aria-invalid");
});

test("From after To marks From invalid, and the mark clears when the period changes", async () => {
  const api = { overview: vi.fn().mockRejectedValueOnce(Object.assign(new Error("Invalid period."), { fields: { from: "From must be on or before To." } })).mockResolvedValue({ staff: [] }) };
  render(<StaffShifts api={api} initialPeriod={{ from: "2026-11-20", to: "2026-11-30" }} />);
  expect(await screen.findByText("From must be on or before To.")).toBeInTheDocument();
  expect(screen.getByLabelText("From")).toHaveAttribute("aria-invalid", "true");
  fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-01" } });
  await waitFor(() => expect(screen.getByLabelText("From")).not.toHaveAttribute("aria-invalid"));
});

test("payroll-api keeps error.fields from the server", async () => {
  const { shiftsApi } = await import("@/lib/payroll-api");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: { message: "Invalid.", fields: { to: "Too long." } } }) }));
  await expect(shiftsApi.overview("2026-01-01", "2026-12-31")).rejects.toMatchObject({ status: 400, fields: { to: "Too long." } });
  vi.unstubAllGlobals();
});

test("a non-Management user behind the permission gate sees no data and no request is made", () => {
  useSession.mockReturnValue({ user: staffUser, loading: false, error: "" });
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const api = { overview: vi.fn() };
  render(<RoleGate permission={PERMISSIONS.VIEW_STAFF_SHIFTS}><StaffShifts api={api} /></RoleGate>);
  expect(screen.queryByText("Staff Shifts")).not.toBeInTheDocument();
  expect(api.overview).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test("#87 staff View their own document in a dialog with view mode, trap focus and return it on Close", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const ownApi = { list: vi.fn().mockResolvedValue({ documents: [{ ...doc, content_type: "image/png" }] }), signedUrl: vi.fn().mockResolvedValue({ url: "https://files.example.invalid/v" }) };
  render(<PersonalDocuments ownApi={ownApi} managerApi={{}} />);
  const trigger = await screen.findByRole("button", { name: "View Passport" });
  expect(screen.getByRole("button", { name: "Download Passport" })).toBeInTheDocument();
  await userEvent.click(trigger);
  expect(ownApi.signedUrl).toHaveBeenCalledWith(null, "d1", "view");
  const dialog = await screen.findByRole("dialog", { name: "Passport" });
  expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(within(dialog).getByRole("img", { name: "Passport" })).toHaveAttribute("src", "https://files.example.invalid/v");
  expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();
  await userEvent.tab();
  expect(dialog).toContainElement(document.activeElement);
  await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(trigger).toHaveFocus());
});

test("#87 a PDF opens in a frame with an Open in new tab fallback, and an image that fails offers Try again with a fresh link", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const signedUrl = vi.fn().mockResolvedValueOnce({ url: "https://files.example.invalid/1" }).mockResolvedValue({ url: "https://files.example.invalid/2" });
  const ownApi = { list: vi.fn().mockResolvedValue({ documents: [{ ...doc, content_type: "image/jpeg" }] }), signedUrl };
  render(<PersonalDocuments ownApi={ownApi} managerApi={{}} />);
  await userEvent.click(await screen.findByRole("button", { name: "View Passport" }));
  const image = await screen.findByRole("img", { name: "Passport" });
  fireEvent.error(image);
  expect(await screen.findByRole("alert")).toHaveTextContent("may have expired");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("img", { name: "Passport" })).toHaveAttribute("src", "https://files.example.invalid/2");
  expect(signedUrl).toHaveBeenCalledTimes(2);
});

test("#87 a PDF document shows in a titled frame with an Open in new tab link", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const ownApi = { list: vi.fn().mockResolvedValue({ documents: [{ ...doc, content_type: "application/pdf" }] }), signedUrl: vi.fn().mockResolvedValue({ url: "https://files.example.invalid/p" }) };
  render(<PersonalDocuments ownApi={ownApi} managerApi={{}} />);
  await userEvent.click(await screen.findByRole("button", { name: "View Passport" }));
  expect(await screen.findByTitle("Passport")).toHaveAttribute("src", "https://files.example.invalid/p");
  expect(screen.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", "https://files.example.invalid/p");
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("#87 an expired or refused document link shows the message on the row and View can be retried", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const ownApi = { list: vi.fn().mockResolvedValue({ documents: [doc] }), signedUrl: vi.fn().mockRejectedValueOnce(new Error("The link could not be created.")).mockResolvedValue({ url: "https://files.example.invalid/ok" }) };
  render(<PersonalDocuments ownApi={ownApi} managerApi={{}} />);
  await userEvent.click(await screen.findByRole("button", { name: "View Passport" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The link could not be created.");
  await userEvent.click(screen.getByRole("button", { name: "View Passport" }));
  expect(await screen.findByRole("dialog", { name: "Passport" })).toBeInTheDocument();
});

test("#87 Management View uses the Management document route for the chosen person", async () => {
  useSession.mockReturnValue({ user: managerUser });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ staff: [{ id: 5, full_name: "Sample Person" }] }) }));
  const ownApi = { list: vi.fn().mockResolvedValue({ documents: [] }), signedUrl: vi.fn() };
  const managerApi = { list: vi.fn().mockResolvedValue({ documents: [doc] }), signedUrl: vi.fn().mockResolvedValue({ url: "https://files.example.invalid/m" }) };
  render(<PersonalDocuments ownApi={ownApi} managerApi={managerApi} />);
  await screen.findByRole("option", { name: "Sample Person" });
  await userEvent.selectOptions(screen.getByLabelText("Staff member"), "5");
  await userEvent.click(await screen.findByRole("button", { name: "View Passport" }));
  expect(managerApi.signedUrl).toHaveBeenCalledWith(5, "d1", "view");
  expect(ownApi.signedUrl).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test("#87 payslip View shows the PDF from a blob URL, releases it on close and does not save a file", async () => {
  useSession.mockReturnValue({ user: staffUser });
  const create = vi.fn(() => "blob:view-1"); const revoke = vi.fn();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
  const blob = new Blob(["%PDF"], { type: "application/pdf" });
  const api = { list: vi.fn().mockResolvedValue(slips), download: vi.fn(), view: vi.fn().mockResolvedValue(blob) };
  const save = vi.fn();
  render(<Payslips api={api} save={save} />);
  const trigger = await screen.findByRole("button", { name: "View payslip for November 2026" });
  expect(screen.getByRole("button", { name: "Download payslip for November 2026" })).toBeInTheDocument();
  await userEvent.click(trigger);
  expect(api.view).toHaveBeenCalledWith(null, "2026-11");
  const dialog = await screen.findByRole("dialog", { name: "Payslip for November 2026" });
  expect(within(dialog).getByTitle("Payslip for November 2026")).toHaveAttribute("src", "blob:view-1");
  expect(within(dialog).getByRole("link", { name: "Open in new tab" })).toHaveAttribute("href", "blob:view-1");
  expect(save).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(revoke).toHaveBeenCalledWith("blob:view-1");
  await waitFor(() => expect(trigger).toHaveFocus());
  vi.unstubAllGlobals();
});

test("#87 payslip View announces a refused request (409 and generic) and Management uses the staff route", async () => {
  useSession.mockReturnValue({ user: managerUser });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ staff: [{ id: 5, full_name: "Sample Person" }] }) }));
  const conflict = Object.assign(new Error("A pay rate has not been recorded for this person."), { status: 409 });
  const api = { list: vi.fn().mockResolvedValue(slips), download: vi.fn(), view: vi.fn().mockRejectedValueOnce(conflict).mockRejectedValueOnce(new Error("Payslips unavailable.")) };
  render(<Payslips api={api} save={vi.fn()} />);
  await screen.findByRole("option", { name: "Sample Person" });
  await userEvent.selectOptions(screen.getByLabelText("Staff member"), "5");
  await userEvent.click(await screen.findByRole("button", { name: "View payslip for October 2026" }));
  expect(api.view).toHaveBeenCalledWith(5, "2026-10");
  expect(await screen.findByRole("alert")).toHaveTextContent("Ask Management to record a pay rate.");
  await userEvent.click(screen.getByRole("button", { name: "View payslip for October 2026" }));
  expect(await screen.findByText("Payslips unavailable.")).toBeInTheDocument();
  vi.unstubAllGlobals();
});

test("#87 the payroll API requests view mode and the inline PDF on the same routes", async () => {
  const { ownDocumentsApi, payslipsApi } = await import("@/lib/payroll-api");
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ url: "u" }), blob: async () => new Blob(["x"]) });
  vi.stubGlobal("fetch", fetchMock);
  await ownDocumentsApi.signedUrl(null, "d1", "view");
  expect(fetchMock.mock.calls[0][0]).toMatch(/\/me\/documents\/d1\/signed-url$/);
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ mode: "view" });
  await ownDocumentsApi.signedUrl(null, "d1");
  expect(fetchMock.mock.calls[1][1].body).toBeUndefined();
  await payslipsApi.view(5, "2026-11");
  expect(fetchMock.mock.calls[2][0]).toMatch(/\/staff\/5\/payslips\/2026-11\.pdf\?inline=1$/);
  await payslipsApi.view(null, "2026-11");
  expect(fetchMock.mock.calls[3][0]).toMatch(/\/me\/payslips\/2026-11\.pdf\?inline=1$/);
  vi.unstubAllGlobals();
});
