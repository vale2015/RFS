import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import ChatReplyActions from "./ChatReplyActions";
import { PERMISSIONS } from "@/lib/permissions";

vi.mock("next/link", () => ({ default: ({ children, href, onClick, className }) => <a className={className} href={href} onClick={onClick}>{children}</a> }));

const own = [PERMISSIONS.VIEW_OWN_PROFILE, PERMISSIONS.VIEW_OWN_DOCUMENTS, PERMISSIONS.VIEW_OWN_PAYSLIPS, PERMISSIONS.VIEW_OWN_SHIFTS];
const staff = { id: 3, role: "staff", permissions: own };
const manager = { id: 7, role: "manager", permissions: [...own, PERMISSIONS.VIEW_STAFF_PAYSLIPS] };
const download = (path) => ({ type: "download", label: "Download payslip PDF (2026-10)", path, filename: "payslip-2026-10.pdf" });

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test("allowlisted links render, and everything else never becomes a link or button", () => {
  const reply = { text: "Here", actions: [
    { type: "link", label: "Open Personal Documents", href: "/dashboard/personal-documents" },
    { type: "link", label: "Click me", href: "https://evil.example" },
    { type: "link", label: "Script", href: "javascript:alert(1)" },
    { type: "download", label: "Get file", path: "/me/documents/4/signed-url" },
    { type: "download", label: "Other user", path: "/staff/9/payslips/2026-10.pdf" },
    { type: "unknown", label: "Boo" },
  ] };
  render(<ChatReplyActions reply={reply} user={staff} />);
  const links = screen.getAllByRole("link");
  expect(links).toHaveLength(1);
  expect(links[0]).toHaveAttribute("href", "/dashboard/personal-documents");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(document.querySelector("a[href^='http'], a[href^='javascript']")).toBeNull();
});

test("a reply with only rejected actions renders nothing", () => {
  const { container } = render(<ChatReplyActions reply={{ text: "x", actions: [{ type: "link", href: "//evil.example" }] }} user={staff} />);
  expect(container).toBeEmptyDOMElement();
});

test("a pay reply shows the demonstration notice when the text lacks it, and not twice when it has it", () => {
  const reply = { source: "my_payslip_pdf", text: "Your payslip", actions: [download("/me/payslips/2026-10.pdf")] };
  const { unmount } = render(<ChatReplyActions reply={reply} user={staff} />);
  expect(screen.getByRole("note")).toHaveTextContent("Demonstration payslip, not a legal document.");
  unmount();
  render(<ChatReplyActions reply={{ ...reply, text: "Your payslip. Demonstration payslip, not a legal document." }} user={staff} />);
  expect(screen.queryByRole("note")).not.toBeInTheDocument();
});

test("own payslip view uses the #87 viewer, Escape closes it and focus returns to the opener", async () => {
  const user = userEvent.setup();
  const api = { view: vi.fn().mockResolvedValue(new Blob(["pdf"])), download: vi.fn() };
  render(<ChatReplyActions reply={{ actions: [download("/me/payslips/2026-10.pdf")], source: "my_payslip_pdf", text: "" }} user={staff} api={api} />);
  const view = screen.getByRole("button", { name: "View payslip PDF for October 2026" });
  await user.click(view);
  const dialog = await screen.findByRole("dialog", { name: "Payslip for October 2026" });
  expect(dialog).toBeInTheDocument();
  expect(api.view).toHaveBeenCalledWith(null, "2026-10", null);
  expect(document.querySelector("iframe")).toHaveAttribute("src", "blob:test");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(view).toHaveFocus());
});

test("own payslip download saves payslip-<month>.pdf using the server filename never", async () => {
  const user = userEvent.setup();
  const blob = new Blob(["pdf"]);
  const api = { view: vi.fn(), download: vi.fn().mockResolvedValue(blob) };
  const save = vi.fn();
  render(<ChatReplyActions reply={{ actions: [{ ...download("/me/payslips/2026-10.pdf"), filename: "../evil.exe" }], source: "my_payslip_pdf", text: "" }} user={staff} api={api} save={save} />);
  await user.click(screen.getByRole("button", { name: "Download payslip PDF for October 2026" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(blob, "payslip-2026-10.pdf"));
  expect(api.download).toHaveBeenCalledWith(null, "2026-10", null);
});

test("management payslip action carries the staff id and chat source", async () => {
  const user = userEvent.setup();
  const api = { view: vi.fn(), download: vi.fn().mockResolvedValue(new Blob(["pdf"])) };
  render(<ChatReplyActions reply={{ actions: [download("/staff/12/payslips/2026-10.pdf?source=chat")], source: "staff_payslips", text: "" }} user={manager} api={api} save={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Download payslip PDF for October 2026" }));
  await waitFor(() => expect(api.download).toHaveBeenCalledWith(12, "2026-10", "chat"));
});

test("a staff user never gets the management payslip action", () => {
  const { container } = render(<ChatReplyActions reply={{ actions: [download("/staff/12/payslips/2026-10.pdf?source=chat")], text: "x" }} user={staff} />);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(container.querySelector("button")).toBeNull();
});

test("a failed download shows an alert", async () => {
  const user = userEvent.setup();
  const api = { view: vi.fn(), download: vi.fn().mockRejectedValue(Object.assign(new Error("No pay rate."), { status: 409 })) };
  render(<ChatReplyActions reply={{ actions: [download("/me/payslips/2026-10.pdf")], text: "x" }} user={staff} api={api} save={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Download payslip PDF for October 2026" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("No pay rate. Ask Management to record a pay rate.");
});
