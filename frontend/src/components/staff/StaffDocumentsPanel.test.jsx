import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import StaffDocumentsPanel from "./StaffDocumentsPanel";

let documentsApi;
const stored = (type, id) => ({ id, doc_type: type, state: "stored", content_type: "application/pdf", size_bytes: 2048, uploaded_at: "2026-11-30T09:00:00Z" });
const pdf = (name = "a.pdf", type = "application/pdf") => new File(["x"], name, { type });

beforeEach(() => {
  documentsApi = { list: vi.fn().mockResolvedValue({ documents: [stored("passport", "d1")] }), upload: vi.fn().mockResolvedValue({ account_activated: false }), signedUrl: vi.fn().mockResolvedValue({ url: "https://files.example/signed", expires_in: 60 }) };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test("lists status per document and shows the contract as outstanding", async () => {
  render(<StaffDocumentsPanel userId={7} canManage documentsApi={documentsApi} accountStatus="invited" />);
  expect(await screen.findByText("Uploaded")).toBeInTheDocument();
  expect(screen.getAllByText("Required")).toHaveLength(3);
  expect(screen.getByText("Outstanding")).toBeInTheDocument();
  expect(screen.getByText(/Pending account/)).toBeInTheDocument();
  expect(screen.getByText(/Still needed: Right to work, Tax document, CV/)).toBeInTheDocument();
});

test("renders nothing and never lists documents without the document permission", () => {
  const { container } = render(<StaffDocumentsPanel userId={7} canManage={false} documentsApi={documentsApi} />);
  expect(container).toBeEmptyDOMElement();
  expect(documentsApi.list).not.toHaveBeenCalled();
});

test("downloads through a signed URL on request", async () => {
  const user = userEvent.setup();
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  render(<StaffDocumentsPanel userId={7} canManage documentsApi={documentsApi} />);
  await user.click(await screen.findByRole("button", { name: "Download Passport" }));
  expect(documentsApi.signedUrl).toHaveBeenCalledWith(7, "d1");
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  click.mockRestore();
});

test("replacing a stored document names the current one and reports activation", async () => {
  const user = userEvent.setup();
  const onActivated = vi.fn();
  documentsApi.upload.mockResolvedValue({ account_activated: true });
  render(<StaffDocumentsPanel userId={7} canManage documentsApi={documentsApi} accountStatus="invited" onActivated={onActivated} />);
  await user.upload(await screen.findByLabelText(/^Replace Passport/), pdf());
  expect(documentsApi.upload).toHaveBeenCalledWith(7, "passport", expect.any(File), "d1");
  expect(await screen.findByText(/account is now active/)).toBeInTheDocument();
  expect(onActivated).toHaveBeenCalled();
  expect(screen.queryByText(/Pending account/)).not.toBeInTheDocument();
});

test("rejects an unsupported or oversized file before upload", async () => {
  const user = userEvent.setup({ applyAccept: false });
  render(<StaffDocumentsPanel userId={7} canManage documentsApi={documentsApi} />);
  await user.upload(await screen.findByLabelText(/^Upload CV/), pdf("a.exe", "application/x-msdownload"));
  expect(screen.getByText("Use a PDF, JPEG or PNG file.")).toBeInTheDocument();
  const big = pdf("big.pdf");
  Object.defineProperty(big, "size", { value: 5 * 1024 * 1024 });
  await user.upload(screen.getByLabelText(/^Upload Tax document/), big);
  expect(screen.getByText("The file must be 4 MB or smaller.")).toBeInTheDocument();
  expect(documentsApi.upload).not.toHaveBeenCalled();
});

test("selection mode collects one file per type for the registration form", async () => {
  const user = userEvent.setup();
  const onFilesChange = vi.fn();
  render(<StaffDocumentsPanel canManage documentsApi={documentsApi} files={{}} onFilesChange={onFilesChange} />);
  await user.upload(screen.getByLabelText(/^Upload CV/), pdf("cv.pdf"));
  expect(onFilesChange).toHaveBeenCalledWith({ cv: expect.any(File) });
  expect(documentsApi.list).not.toHaveBeenCalled();
});

test("#87 Management View opens the document in a labelled dialog with the view-mode link, and focus returns on Escape", async () => {
  const user = userEvent.setup();
  render(<StaffDocumentsPanel userId={7} canManage documentsApi={documentsApi} />);
  const trigger = await screen.findByRole("button", { name: "View Passport" });
  await user.click(trigger);
  expect(documentsApi.signedUrl).toHaveBeenCalledWith(7, "d1", "view");
  const dialog = await screen.findByRole("dialog", { name: "Passport" });
  expect(dialog.querySelector("iframe")).toHaveAttribute("src", "https://files.example/signed");
  expect(screen.getByRole("link", { name: "Open in new tab" })).toHaveAttribute("target", "_blank");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(trigger).toHaveFocus());
});

test("#87 a refused View link is announced on the row and can be retried", async () => {
  const user = userEvent.setup();
  documentsApi.signedUrl = vi.fn().mockRejectedValueOnce(new Error("Document not found.")).mockResolvedValue({ url: "https://files.example/again" });
  render(<StaffDocumentsPanel userId={7} canManage documentsApi={documentsApi} />);
  await user.click(await screen.findByRole("button", { name: "View Passport" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Document not found.");
  await user.click(screen.getByRole("button", { name: "View Passport" }));
  expect(await screen.findByRole("dialog", { name: "Passport" })).toBeInTheDocument();
  expect(screen.queryByText("Document not found.")).not.toBeInTheDocument();
});

test("#87 View is hidden where Download is hidden", async () => {
  render(<StaffDocumentsPanel userId={7} canManage allowDownload={false} documentsApi={documentsApi} />);
  await screen.findByText("Uploaded");
  expect(screen.queryByRole("button", { name: "View Passport" })).not.toBeInTheDocument();
});

test("#87 Escape on the viewer closes only the viewer, not the dialog beneath", async () => {
  const user = userEvent.setup();
  const outer = vi.fn();
  document.addEventListener("keydown", outer);
  render(<StaffDocumentsPanel userId={7} canManage documentsApi={documentsApi} />);
  await user.click(await screen.findByRole("button", { name: "View Passport" }));
  await screen.findByRole("dialog");
  await user.keyboard("{Escape}");
  expect(outer).not.toHaveBeenCalled();
  document.removeEventListener("keydown", outer);
});
