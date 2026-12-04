import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import ManagerChat from "./ManagerChat";
import useSession from "@/hooks/useSession";
import { PERMISSIONS } from "@/lib/permissions";

vi.mock("@/hooks/useSession", () => ({ default: vi.fn() }));
vi.mock("next/link", () => ({ default: ({ children, href, onClick, className }) => <a className={className} href={href} onClick={onClick}>{children}</a> }));
vi.mock("@/components/staff/StaffManagement", () => ({ default: () => <div>Secure staff workspace</div> }));
vi.mock("@/lib/report-download", () => ({ downloadManagementReport: vi.fn(), downloadSavedReport: vi.fn() }));

beforeEach(() => {
  useSession.mockReturnValue({ user: { id: 7, role: "manager" } });
  vi.stubGlobal("requestAnimationFrame", (callback) => setTimeout(callback, 0));
  vi.stubGlobal("cancelAnimationFrame", (id) => clearTimeout(id));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ conversation_enabled: true, model_enabled: false }),
  }));
});

const chatReady = () => waitFor(() => expect(screen.getByRole("textbox", { name: "Your message" })).toBeEnabled());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("manager sees branded chat on open, and suggested requests only prefill", async () => {
  const user = userEvent.setup();
  render(<ManagerChat />);
  const launcher = screen.getByRole("button", { name: "Open RFS assistant" });
  await user.click(launcher);
  await chatReady();
  expect(screen.getByText(/Hi there! I’m your RFS Assistant/)).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Your message" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Generate a report" }));
  expect(screen.getByRole("textbox", { name: "Your message" })).toHaveValue("Generate a report");
  expect(screen.getByRole("button", { name: "Check today's bookings" })).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(launcher).toHaveFocus();
  await user.click(launcher);
  await screen.findByRole("dialog");
  expect(screen.getAllByText(/Hi there! I’m your RFS Assistant/)).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("typed staff request starts private conversation and other controls remain available", async () => {
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "I can manage staff here.", workspace: "staff" }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "manage staff");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByRole("region", { name: "Private staff conversation" })).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Other staff controls" }));
  expect(await screen.findByText("Secure staff workspace")).toBeInTheDocument();
  expect(fetch.mock.calls.filter(([url, options]) => url === "/api/chatbot" && options?.method === "POST")).toHaveLength(0);
});

test("an undated report opens an in-chat calendar and choosing a date generates that report", async () => {
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Choose a date in the calendar below.", date_picker: { intent: "report", days: 7, format: null } }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Report generated for selected day", report_ref: { selected_date: "2026-11-01", days_ahead: 7 } }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "generate me a report");
  await user.click(screen.getByRole("button", { name: "Send" }));
  const calendar = await screen.findByRole("group", { name: "Choose a report date" });
  await waitFor(() => expect(calendar).toHaveFocus());
  await user.tab();
  expect(calendar).toContainElement(document.activeElement);
  const day = document.querySelector(".manager-chat-calendar .react-datepicker__day--001:not(.react-datepicker__day--outside-month)");
  expect(day).not.toBeNull();
  fireEvent.click(day);
  expect(await screen.findByText("Report generated for selected day")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Your message" })).toHaveFocus());
  expect(screen.queryByRole("group", { name: "Choose a report date" })).not.toBeInTheDocument();
  const request = JSON.parse(fetch.mock.calls.at(-1)[1].body);
  expect(request.message).toMatch(/^generate a 7-day report for \d{4}-\d{2}-01$/);
});

test("calendar controls remain present at a 320px viewport", async () => {
  vi.stubGlobal("innerWidth", 320);
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Choose a date.", date_picker: { intent: "report", days: 7, format: null } }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "generate a report");
  await user.click(screen.getByRole("button", { name: "Send" }));
  const calendar = await screen.findByRole("group", { name: "Choose a report date" });
  expect(calendar.querySelectorAll("select")).toHaveLength(2);
  expect(calendar.querySelector(".react-datepicker__day--001:not(.react-datepicker__day--outside-month)")).not.toBeNull();
});

test("calendar selection preserves an explicitly requested 10-day report horizon", async () => {
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Choose a date.", date_picker: { intent: "report", days: 10, format: null } }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Ten-day report ready", report_ref: { selected_date: "2026-11-01", days_ahead: 10 } }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "generate a 10-day report");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("group", { name: "Choose a report date" });
  const day = document.querySelector(".manager-chat-calendar .react-datepicker__day--001:not(.react-datepicker__day--outside-month)");
  expect(day).not.toBeNull();
  fireEvent.click(day);
  expect(await screen.findByText("Ten-day report ready")).toBeInTheDocument();
  expect(JSON.parse(fetch.mock.calls.at(-1)[1].body).message).toMatch(/^generate a 10-day report for \d{4}-\d{2}-01$/);
});

test("a typed date after the report prompt uses the report route without AI", async () => {
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Choose a date in the calendar below.", date_picker: { intent: "report", days: 10, format: null } }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Report for 2026-06-15", report_ref: { selected_date: "2026-06-15", days_ahead: 10 } }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  const composer = screen.getByRole("textbox", { name: "Your message" });
  await user.type(composer, "generate a 10-day report");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("group", { name: "Choose a report date" });
  await user.type(composer, "2026-06-15");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("Report for 2026-06-15")).toBeInTheDocument();
  expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ message: "generate a 10-day report for 2026-06-15" });
});

test("New chat dismisses a pending report calendar without generating anything", async () => {
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Choose a date.", date_picker: { intent: "report", days: 7, format: null } }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "generate a report");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("group", { name: "Choose a report date" });
  await user.click(screen.getByRole("button", { name: "New chat" }));
  expect(screen.queryByRole("group", { name: "Choose a report date" })).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("typed fresh-chat command clears transcript, staff workspace and report follow-up context", async () => {
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Generated report #8", report_ref: { selected_date: "2026-11-29", days_ahead: 7, id: 8 } }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Staff accounts ready.", workspace: "staff" }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ reset: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Which report date?" }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  const composer = screen.getByRole("textbox", { name: "Your message" });
  await user.type(composer, "report for 2026-11-29");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Generated report #8");
  await user.type(composer, "account controls");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Secure staff workspace");
  await user.type(composer, "start a brand new chat");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(screen.queryByText("Secure staff workspace")).not.toBeInTheDocument());
  expect(screen.queryByText("Generated report #8")).not.toBeInTheDocument();
  expect(screen.queryByText("start a brand new chat")).not.toBeInTheDocument();
  expect(composer).toHaveValue("");
  await waitFor(() => expect(composer).toHaveFocus());
  await user.type(composer, "save it");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Which report date?");
  expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ message: "save it" });
});

test("New chat button resets locally and returns keyboard focus to the composer", async () => {
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "I can account controls here.", workspace: "staff" }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  const composer = screen.getByRole("textbox", { name: "Your message" });
  await user.type(composer, "account controls");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Secure staff workspace");
  const reset = screen.getByRole("button", { name: "New chat" });
  await user.click(reset);
  expect(screen.queryByText("Secure staff workspace")).not.toBeInTheDocument();
  expect(screen.queryByText("account controls")).not.toBeInTheDocument();
  await waitFor(() => expect(composer).toHaveFocus());
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("restricted roles never see the launcher", () => {
  useSession.mockReturnValue({ user: { id: 9, role: "staff" } });
  render(<ManagerChat />);
  expect(screen.queryByRole("button", { name: "Open RFS assistant" })).not.toBeInTheDocument();
});

test("new chat cancels the protected draft and staff details never enter the generic transcript or API", async () => {
  const user = userEvent.setup();
  let draft = { id: "private-draft", kind: "register", state: "draft", revision: 1, draft: {} };
  fetch.mockImplementation(async (url, options = {}) => {
    let body;
    if (url === "/api/chatbot") body = { conversation_enabled: true };
    else if (url.endsWith("/roles")) body = { roles: [{ id: 3, role_name: "Server" }] };
    else if (url.endsWith("/current")) body = { action: null };
    else if (options.method === "PATCH") { draft = { ...draft, draft: JSON.parse(options.body), revision: 2 }; body = { action: draft }; }
    else body = { action: draft };
    return { ok: true, json: async () => body };
  });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "register staff");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await user.type(await screen.findByRole("textbox", { name: "Email" }), "private@example.test");
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("textbox", { name: "Given name" });
  expect(screen.queryByRole("textbox", { name: "Your message" })).not.toBeInTheDocument();
  expect(document.querySelector(".manager-chat-message.manager-chat-user")).toBeNull();
  await user.click(screen.getByRole("button", { name: "New chat" }));
  await screen.findByRole("textbox", { name: "Your message" });
  expect(fetch.mock.calls.filter(([, options]) => options.method === "DELETE")).toHaveLength(1);
  expect(fetch.mock.calls.some(([url, options]) => url === "/api/chatbot" && options.method === "POST")).toBe(false);
  expect(screen.queryByText("private@example.test")).not.toBeInTheDocument();
});

test.each(["Cancel staff change", "Finish"])("%s returns focus to the general composer", async (exitButton) => {
  const user = userEvent.setup();
  sessionStorage.clear();
  if (exitButton === "Finish") sessionStorage.setItem("rfs-staff-action:7", JSON.stringify({ id: "completed-receipt", revision: 6 }));
  fetch.mockImplementation(async (url) => {
    const body = url === "/api/chatbot" ? { conversation_enabled: true }
      : url.endsWith("/roles") ? { roles: [] }
        : url.endsWith("/current") ? { action: null }
          : { action: { id: "completed-receipt", kind: "register", state: "completed", result: { id: 42, full_name: "Example Account", email: "example@example.test" } } };
    return { ok: true, json: async () => body };
  });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  fireEvent.change(screen.getByRole("textbox", { name: "Your message" }), { target: { value: "manage staff" } });
  await user.click(screen.getByRole("button", { name: "Send" }));
  const button = await screen.findByRole("button", { name: exitButton, exact: true });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Your message" })).toHaveFocus());
  expect(screen.queryByRole("region", { name: "Private staff conversation" })).not.toBeInTheDocument();
});

test.each([
  "register Alex Example alex@example.test",
  "deactivate Alex Example alex@example.test",
  "please register Alex Example alex@example.test",
  "Can you please suspend Alex Example alex@example.test",
  "please reactivate alex@example.test",
  "Can you reset password for Alex Example alex@example.test",
  "please edit Alex Example alex@example.test",
  "please register Alex Example alex@example.test password=hidden-value",
  "can you please deactivate Alex Example alex@example.test",
  "I need to register Alex Example alex@example.test",
  "Can you please edit Alex Example alex@example.test token=hidden-value",
  "please find staff Alex Example alex@example.test secret=hidden-value",
  "please, register Alex Example alex@example.test",
  "I’d like to register Alex Example alex@example.test",
  "I'd like to deactivate Alex Example alex@example.test",
  "Register Alex Example alex@example.test password=hidden-value",
  "Register Alex Example alex@example.test",
  "Update report then deactivate Alex Example alex@example.test",
  "register for a concert and deactivate Alex Example alex@example.test",
  "Edit Alex Example alex@example.test token=hidden-value",
  "I would like Alex Example alex@example.test to be registered",
])("account request remains private before generic history/API: %s", async (message) => {
  const user = userEvent.setup();
  sessionStorage.clear();
  fetch.mockImplementation(async (url) => {
    const body = url === "/api/chatbot" ? { conversation_enabled: true }
      : url.endsWith("/roles") ? { roles: [{ id: 3, role_name: "Server" }] }
        : url.endsWith("/current") ? { action: null }
          : url.includes("chat-lookup") ? { matches: [] }
            : { action: { id: "private-draft", kind: "register", state: "draft", revision: 1, draft: {} } };
    return { ok: true, json: async () => body };
  });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  fireEvent.change(screen.getByRole("textbox", { name: "Your message" }), { target: { value: message } });
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("region", { name: "Private staff conversation" });
  await waitFor(() => expect(screen.queryByText("Checking staff details…")).not.toBeInTheDocument());
  expect(document.querySelector(".manager-chat-user")).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Your message" })).not.toBeInTheDocument();
  expect(fetch.mock.calls.some(([url, options]) => url === "/api/chatbot" && options?.method === "POST")).toBe(false);
  const writes = fetch.mock.calls.filter(([, options]) => options?.method === "POST");
  expect(writes.every(([url, options]) => url === "/api/backend/staff/chat-actions" && options.body === JSON.stringify({ kind: "register" }))).toBe(true);
  expect(JSON.stringify(writes)).not.toMatch(/Alex|alex@example|hidden-value/);
  expect(fetch.mock.calls.some(([url]) => url.includes("hidden-value"))).toBe(false);
  if (/[’']d|please,|\b(and|then)\b|;|hidden-value/.test(message)) {
    expect(screen.getByRole("button", { name: "Register a staff member" })).toBeInTheDocument();
    expect(fetch.mock.calls.some(([url]) => url.includes("chat-lookup"))).toBe(false);
    expect(writes).toHaveLength(0);
  }
});


test("Manage staff shortcut opens private choices without general transcript or API writes", async () => {
  const user = userEvent.setup();
  fetch.mockImplementation(async (url) => ({ ok: true, json: async () => url.endsWith("/roles") ? { roles: [] } : url.endsWith("/current") ? { action: null } : { conversation_enabled: true } }));
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await user.click(await screen.findByRole("button", { name: "Manage staff" }));
  await screen.findByRole("button", { name: "Register a staff member" });
  expect(screen.queryByRole("button", { name: "Manage staff" })).not.toBeInTheDocument();
  expect(screen.queryByText("Manage staff", { selector: ".manager-chat-user p" })).not.toBeInTheDocument();
  expect(fetch.mock.calls.every(([, options]) => !options?.method || options.method === "GET")).toBe(true);
});

test("Manage staff shortcut restores existing review without creating or cancelling a draft", async () => {
  const user = userEvent.setup();
  fetch.mockImplementation(async (url) => ({ ok: true, json: async () => url.endsWith("/roles") ? { roles: [] } : url.endsWith("/current") ? { action: { id: "synthetic-review", kind: "register", state: "review", revision: 6, draft: { full_name: "Test Example", email: "test@example.test", application_role: "manager", staff_role_id: null }, after: { full_name: "Test Example", email: "test@example.test", application_role: "manager", staff_role_id: null } } } : { conversation_enabled: true } }));
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await user.click(await screen.findByRole("button", { name: "Manage staff" }));
  await screen.findByRole("heading", { name: "Account details" });
  expect(screen.getByLabelText("Password", { exact: true })).toHaveValue("");
  expect(fetch.mock.calls.every(([, options]) => !options?.method || options.method === "GET")).toBe(true);
});

test("after staff management is opened the guard also applies to free chat text, and a fresh chat relaxes it", async () => {
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "manage staff");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await user.click(await screen.findByRole("button", { name: "Other staff controls" }));
  await screen.findByText("Secure staff workspace");
  const posts = () => fetch.mock.calls.filter(([url, options]) => url === "/api/chatbot" && options?.method === "POST");
  for (const text of ["her birthday is 12/04/1990", "she lives at SW1A  1AA", "passport 1234 5678 9"]) {
    await user.type(screen.getByRole("textbox", { name: "Your message" }), text);
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findAllByText(/enter personal details in the secure staff fields/)).not.toHaveLength(0);
    expect(screen.queryByText(text)).not.toBeInTheDocument();
  }
  expect(posts()).toHaveLength(0);
});

const OWN_PERMISSIONS = [PERMISSIONS.VIEW_OWN_PROFILE, PERMISSIONS.VIEW_OWN_DOCUMENTS, PERMISSIONS.VIEW_OWN_PAYSLIPS, PERMISSIONS.VIEW_OWN_SHIFTS];

test.each(["staff", "supervisor"])("%s with own-data permissions sees the assistant with only own prompts and no staff controls", async (role) => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 9, role, permissions: OWN_PERMISSIONS } });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  expect(screen.getByRole("dialog", { name: "RFS AI" })).toBeInTheDocument();
  expect(screen.getByText("Your pay, shifts and documents")).toBeInTheDocument();
  const prompts = within(screen.getByLabelText("Suggested requests")).getAllByRole("button").map((button) => button.textContent);
  expect(prompts).toEqual(["Show my payslips", "My shifts this week", "Are my documents complete?"]);
  expect(screen.queryByRole("button", { name: "Manage staff" })).not.toBeInTheDocument();
  expect(screen.queryByText(/manager/i)).not.toBeInTheDocument();
  expect(screen.queryByText(/reports or help you manage your staff/)).not.toBeInTheDocument();
});

test("a staff user typing a staff command goes to the server and never opens the Management staff flow", async () => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 9, role: "staff", permissions: OWN_PERMISSIONS } });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "You can only see your own documents, payslips and shifts." }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "manage staff");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText(/only see your own/)).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Private staff conversation" })).not.toBeInTheDocument();
});

test("staff sees only own prompts when one permission is missing", async () => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 9, role: "staff", permissions: [PERMISSIONS.VIEW_OWN_PAYSLIPS] } });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  expect(within(screen.getByLabelText("Suggested requests")).getAllByRole("button").map((button) => button.textContent)).toEqual(["Show my payslips"]);
});

test("management keeps its prompts and gains the own-data ones", async () => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 7, role: "manager", permissions: [...OWN_PERMISSIONS, PERMISSIONS.VIEW_STAFF_SHIFTS] } });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  const prompts = within(screen.getByLabelText("Suggested requests")).getAllByRole("button").map((button) => button.textContent);
  expect(prompts).toEqual(["Manage staff", "Check today's bookings", "Show reservation forecast", "Suggest staffing for this week", "Generate a report", "Show my payslips", "My shifts this week", "Are my documents complete?", "Staff shifts this week"]);
  expect(screen.getByText(/Hi there! I’m your RFS Assistant! I’m here to make your day easier/)).toBeInTheDocument();
});

test("structured reply actions render only when allowlisted, with the pay notice", async () => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 9, role: "staff", permissions: OWN_PERMISSIONS } });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Your payslip for October 2026: 10.00 hours worked, gross pay GBP 100.00.", source: "my_payslip_month", actions: [
    { type: "download", label: "Download payslip PDF (2026-10)", path: "/me/payslips/2026-10.pdf", filename: "payslip-2026-10.pdf" },
    { type: "link", label: "Phish", href: "https://evil.example" },
    { type: "download", label: "Other", path: "/staff/9/payslips/2026-10.pdf?source=chat" },
  ] }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "payslip for October");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByRole("button", { name: "Download payslip PDF for October 2026" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "View payslip PDF for October 2026" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: /payslip PDF/ })).toHaveLength(2);
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.getByRole("note")).toHaveTextContent("Demonstration payslip, not a legal document.");
});

test("a documents link reply closes the panel when followed and the link target is the Personal Documents page", async () => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 9, role: "supervisor", permissions: OWN_PERMISSIONS } });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Your documents are on the Personal Documents page.", source: "documents_redirect", actions: [{ type: "link", label: "Open Personal Documents", href: "/dashboard/personal-documents" }] }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "where are my documents");
  await user.click(screen.getByRole("button", { name: "Send" }));
  const link = await screen.findByRole("link", { name: "Open Personal Documents" });
  expect(link).toHaveAttribute("href", "/dashboard/personal-documents");
  await user.click(link);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("the panel stays a labelled dialog at a 400px viewport", async () => {
  vi.stubGlobal("innerWidth", 400);
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 9, role: "staff", permissions: OWN_PERMISSIONS } });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  expect(screen.getByRole("dialog", { name: "RFS AI" })).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Your message" })).toHaveFocus();
  expect(screen.getByRole("button", { name: "Close assistant" })).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("a role without own-data permissions never sees the launcher", () => {
  useSession.mockReturnValue({ user: { id: 9, role: "staff", permissions: [PERMISSIONS.VIEW_OWN_PROFILE] } });
  render(<ManagerChat />);
  expect(screen.queryByRole("button", { name: "Open RFS assistant" })).not.toBeInTheDocument();
});

const MANAGER_GREETING = /I can handle reports or help you manage your staff/;
const OWN_GREETING = /I can show your payslips and shifts, check your documents/;

test.each([
  ["manager", { id: 7, role: "manager", permissions: OWN_PERMISSIONS }, MANAGER_GREETING, OWN_GREETING],
  ["staff", { id: 9, role: "staff", permissions: OWN_PERMISSIONS }, OWN_GREETING, MANAGER_GREETING],
  ["supervisor", { id: 9, role: "supervisor", permissions: OWN_PERMISSIONS }, OWN_GREETING, MANAGER_GREETING],
])("the opening greeting follows a session that resolves after mount (%s)", async (_role, resolved, expected, other) => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: null });
  const { rerender } = render(<ManagerChat />);
  useSession.mockReturnValue({ user: resolved });
  rerender(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  expect(screen.getByText(expected)).toBeInTheDocument();
  expect(screen.queryByText(other)).not.toBeInTheDocument();
});

test.each(["staff", "supervisor"])("%s never opens the staff workspace even if a reply says workspace staff", async (role) => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 9, role, permissions: OWN_PERMISSIONS } });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Opening staff.", workspace: "staff", search: "Ana" }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "show staff records");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("Opening staff.")).toBeInTheDocument();
  expect(screen.queryByText("Secure staff workspace")).not.toBeInTheDocument();
});

// #88 P4a: the holiday form opens inside the chat, submits straight to the holiday service and never to the assistant.
test.each(["staff", "supervisor", "manager"])("%s: a holiday request reply opens the form; the submit goes to the holiday service only", async (role) => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 9, role, permissions: [...OWN_PERMISSIONS, PERMISSIONS.REQUEST_HOLIDAY] } });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Fill in the holiday request form below.", source: "holiday_request", holiday_form: true, actions: [{ type: "link", label: "x", href: "/dashboard/holiday-requests" }] }) });
  fetch.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ request: { id: 1 } }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.click(screen.getByRole("textbox", { name: "Your message" })); await user.paste("can i book holidys?");
  await user.click(screen.getByRole("button", { name: "Send" }));
  const form = await screen.findByRole("region", { name: "Holiday request form" });
  fireEvent.change(within(form).getByLabelText("Start date"), { target: { value: "2026-12-23" } });
  fireEvent.change(within(form).getByLabelText("End date"), { target: { value: "2026-12-24" } });
  fireEvent.change(within(form).getByLabelText(/Note/), { target: { value: "PRIVATE-NOTE" } });
  await user.click(within(form).getByRole("button", { name: "Send request" }));
  expect(await within(form).findByText(/pending a decision/)).toBeInTheDocument();
  const urls = fetch.mock.calls.map((call) => String(call[0]));
  expect(urls.filter((url) => url.includes("/api/chatbot"))).toHaveLength(2); // availability check and the one chat message
  const holidayPost = fetch.mock.calls.find((call) => String(call[0]).includes("/me/holiday-requests"));
  expect(holidayPost[1].method).toBe("POST");
  expect(JSON.parse(holidayPost[1].body)).toMatchObject({ start_date: "2026-12-23", end_date: "2026-12-24", note: "PRIVATE-NOTE" });
  const chatBodies = fetch.mock.calls.filter((call) => String(call[0]).includes("/api/chatbot") && call[1]?.method === "POST").map((call) => call[1].body);
  expect(chatBodies.join("")).not.toMatch(/PRIVATE-NOTE|2026-12-23/);
}, 20000);

test("a reply asking for the holiday form is ignored for a user without request_holiday", async () => {
  const user = userEvent.setup();
  useSession.mockReturnValue({ user: { id: 9, role: "staff", permissions: OWN_PERMISSIONS } });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ conversation_enabled: true }) });
  fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ text: "Form please.", holiday_form: true }) });
  render(<ManagerChat />);
  await user.click(screen.getByRole("button", { name: "Open RFS assistant" }));
  await chatReady();
  await user.type(screen.getByRole("textbox", { name: "Your message" }), "holiday");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("Form please.")).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Holiday request form" })).not.toBeInTheDocument();
});
