import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import HolidayRequests from "./HolidayRequests";
import { countHolidayDays, holidayApi } from "@/lib/holiday-api";

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const allowance = { year: 2026, annual_allowance: 28, earned: 12.5, approved: 3, pending: 2, remaining: 7.5 };
const pending = { id: 4, start_date: "2026-12-15", end_date: "2026-12-16", start_half_day: false, end_half_day: false, days: 2, note: "Trip", status: "pending", decision_reason: null };
const rejected = { id: 3, start_date: "2026-11-10", end_date: "2026-11-10", start_half_day: false, end_half_day: false, days: 1, note: null, status: "rejected", decision_reason: "Short staffed" };
const payload = { requests: [pending, rejected], allowance };

function setup(overrides = {}) {
  const api = { list: vi.fn().mockResolvedValue(payload), create: vi.fn().mockResolvedValue({}), cancel: vi.fn().mockResolvedValue({}), ...overrides };
  render(<HolidayRequests api={api} />);
  return api;
}
const fill = (start, end) => { fireEvent.change(screen.getByLabelText("Start date"), { target: { value: start } }); fireEvent.change(screen.getByLabelText("End date"), { target: { value: end } }); };

test("renders allowance with earned to date, requests, status and rejection reason", async () => {
  setup();
  expect(await screen.findByText("Earned to date")).toBeInTheDocument();
  expect(screen.getByText("12.5 days")).toBeInTheDocument();
  for (const label of ["Approved", "Pending", "Remaining"]) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  expect(screen.getByRole("row", { name: /Rejected/ })).toHaveTextContent("Reason: Short staffed");
  expect(screen.getByRole("button", { name: /Cancel request/ })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: /Cancel request/ })).toHaveLength(1);
});

test("counted days skip Mondays and half days take 0.5", async () => {
  setup();
  await screen.findByText("Earned to date");
  fill("2026-12-14", "2026-12-20"); // Mon to Sun
  expect(screen.getByTestId("counted-days")).toHaveTextContent("counts 6 days");
  fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-12-15" } });
  await userEvent.click(screen.getByLabelText("Half day on the first day"));
  expect(screen.getByTestId("counted-days")).toHaveTextContent("counts 5.5 days");
  expect(countHolidayDays("2026-12-14", "2026-12-14", false, false).message).toMatch(/No counted days/);
});

test("submit posts dates, halves and note without any user id, then refreshes", async () => {
  const api = setup();
  await screen.findByText("Earned to date");
  fill("2026-12-22", "2026-12-23");
  await userEvent.type(screen.getByLabelText("Note (optional)"), "Family");
  await userEvent.click(screen.getByRole("button", { name: "Send request" }));
  await waitFor(() => expect(api.create).toHaveBeenCalledWith({ start_date: "2026-12-22", end_date: "2026-12-23", start_half_day: false, end_half_day: false, note: "Family" }));
  expect(Object.keys(api.create.mock.calls[0][0]).some((key) => /user/i.test(key))).toBe(false);
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  expect(await screen.findByText(/pending a decision/)).toBeInTheDocument();
});

test("a server error is shown as an alert and marks the field", async () => {
  const error = Object.assign(new Error("Check the highlighted fields."), { fields: { start_date: "The start date must not be in the past." } });
  setup({ create: vi.fn().mockRejectedValue(error) });
  await screen.findByText("Earned to date");
  fill("2026-12-22", "2026-12-23");
  await userEvent.click(screen.getByRole("button", { name: "Send request" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Check the highlighted fields.");
  expect(screen.getByLabelText("Start date")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("Start date")).toHaveAccessibleDescription("The start date must not be in the past.");
});

test("Monday-only range is blocked before sending", async () => {
  const api = setup();
  await screen.findByText("Earned to date");
  fill("2026-12-14", "2026-12-14");
  await userEvent.click(screen.getByRole("button", { name: "Send request" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("No counted days");
  expect(api.create).not.toHaveBeenCalled();
});

test("cancel calls the API for the pending request and refreshes; a failure is announced", async () => {
  const api = setup({ cancel: vi.fn().mockRejectedValueOnce(new Error("Only pending requests can be cancelled.")).mockResolvedValue({}) });
  const button = await screen.findByRole("button", { name: /Cancel request/ });
  await userEvent.click(button);
  expect(await within(screen.getByRole("row", { name: /Pending/ })).findByRole("alert")).toHaveTextContent("Only pending");
  await userEvent.click(screen.getByRole("button", { name: /Cancel request/ }));
  await waitFor(() => expect(api.cancel).toHaveBeenLastCalledWith(4));
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
});

test("empty and load error states", async () => {
  const { unmount } = render(<HolidayRequests api={{ list: vi.fn().mockResolvedValue({ requests: [], allowance }) }} />);
  expect(await screen.findByText("You have no holiday requests yet.")).toBeInTheDocument();
  unmount();
  render(<HolidayRequests api={{ list: vi.fn().mockRejectedValue(new Error("Holiday requests unavailable.")) }} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Holiday requests unavailable.");
});

test("the API client uses the own-request routes only", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  await holidayApi.list(); await holidayApi.create({ start_date: "a" }); await holidayApi.cancel(4);
  expect(fetchMock.mock.calls.map((call) => call[0].replace(/^.*\/me/, "/me"))).toEqual(["/me/holiday-requests", "/me/holiday-requests", "/me/holiday-requests/4/cancel"]);
});

// ---- P3b: Management To decide tab ----
const waiting = { id: 9, user_id: 21, full_name: "Ana Silva", job_role: "Waiter", start_date: "2026-12-22", end_date: "2026-12-23", days: 2, note: "Family", status: "pending" };
function setupDecide(overrides = {}, props = {}) {
  const api = { list: vi.fn().mockResolvedValue(payload), listPending: vi.fn().mockResolvedValue({ requests: [waiting] }), approve: vi.fn().mockResolvedValue({}), reject: vi.fn().mockResolvedValue({}), ...overrides };
  render(<HolidayRequests api={api} canDecide initialTab="decide" {...props} />);
  return api;
}

test("To decide tab is absent without decide permission and never fetches pending", async () => {
  const api = { list: vi.fn().mockResolvedValue(payload), listPending: vi.fn() };
  render(<HolidayRequests api={api} initialTab="decide" />);
  await screen.findByText("Earned to date");
  expect(screen.queryByRole("tab", { name: /To decide/ })).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "My requests" })).toBeInTheDocument();
  expect(api.listPending).not.toHaveBeenCalled();
});

test("To decide lists requester, dates, days and note, and approve calls the API then refreshes", async () => {
  const api = setupDecide();
  const row = await screen.findByRole("row", { name: /Ana Silva/ });
  expect(row).toHaveTextContent("22 Dec 2026");
  expect(row).toHaveTextContent("Family");
  expect(row).toHaveTextContent("2");
  await userEvent.click(screen.getByRole("button", { name: /Approve request from Ana Silva/ }));
  await waitFor(() => expect(api.approve).toHaveBeenCalledWith(9));
  await waitFor(() => expect(api.listPending).toHaveBeenCalledTimes(2));
});

test("reject needs a reason, sends it, and a server error stays in the dialog as an alert", async () => {
  const api = setupDecide({ reject: vi.fn().mockRejectedValueOnce(new Error("Already decided.")).mockResolvedValue({}) });
  await userEvent.click(await screen.findByRole("button", { name: /Reject request from Ana Silva/ }));
  const dialog = screen.getByRole("dialog", { name: "Reject request" });
  expect(screen.getByLabelText(/Reason for rejecting/)).toHaveFocus();
  await userEvent.click(within(dialog).getByRole("button", { name: "Reject request" }));
  expect(api.reject).not.toHaveBeenCalled();
  expect(screen.getByLabelText(/Reason for rejecting/)).toHaveAttribute("aria-invalid", "true");
  await userEvent.type(screen.getByLabelText(/Reason for rejecting/), "  Short staffed ");
  await userEvent.click(within(dialog).getByRole("button", { name: "Reject request" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Already decided.");
  expect(api.reject).toHaveBeenCalledWith(9, "Short staffed");
  await userEvent.click(within(dialog).getByRole("button", { name: "Reject request" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(api.listPending).toHaveBeenCalledTimes(2));
});

test("Escape closes the reject dialog and returns focus to the Reject button", async () => {
  setupDecide();
  const opener = await screen.findByRole("button", { name: /Reject request from Ana Silva/ });
  await userEvent.click(opener);
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

test("the deep-linked request is highlighted and focused", async () => {
  setupDecide({}, { focusId: 9 });
  const row = await screen.findByRole("row", { name: /Ana Silva/ });
  await waitFor(() => expect(row).toHaveFocus());
  expect(row).toHaveAttribute("aria-current", "true");
});

test("pending load error is an alert", async () => {
  setupDecide({ listPending: vi.fn().mockRejectedValue(new Error("Not allowed.")) });
  expect(await screen.findByRole("alert")).toHaveTextContent("Not allowed.");
});

test("API client uses the Management decide routes", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  await holidayApi.listPending(); await holidayApi.approve(9); await holidayApi.reject(9, "No");
  expect(fetchMock.mock.calls.map((call) => call[0].replace(/^.*\/holiday-requests/, "/holiday-requests"))).toEqual(["/holiday-requests?status=pending", "/holiday-requests/9/approve", "/holiday-requests/9/reject"]);
  expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ reason: "No" });
});
