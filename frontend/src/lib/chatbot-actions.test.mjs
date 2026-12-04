import assert from "node:assert/strict";
import test from "node:test";
import { PERMISSIONS } from "./permissions.js";
import { DEMO_NOTICE } from "./chatbot-self-service.mjs";
import { PAY_DEMO_NOTICE, canUseAssistant, isPayReply, safeAction, safeActions, suggestionsFor } from "./chatbot-actions.mjs";

const P = PERMISSIONS;
const staff = { id: 3, role: "staff", permissions: [P.VIEW_OWN_PROFILE, P.VIEW_OWN_DOCUMENTS, P.VIEW_OWN_PAYSLIPS, P.VIEW_OWN_SHIFTS] };
const supervisor = { id: 4, role: "supervisor", permissions: [...staff.permissions, P.VIEW_FORECASTS] };
const manager = { id: 7, role: "manager", permissions: [...staff.permissions, P.VIEW_STAFF_PAYSLIPS, P.VIEW_STAFF_SHIFTS, P.VIEW_REPORTS] };

test("the notice wording matches the server template", () => assert.equal(PAY_DEMO_NOTICE, DEMO_NOTICE));

test("visibility follows the role and own-data permissions", () => {
  assert.equal(canUseAssistant(staff), true);
  assert.equal(canUseAssistant(supervisor), true);
  assert.equal(canUseAssistant(manager), true);
  assert.equal(canUseAssistant({ role: "manager", permissions: [] }), true);
  assert.equal(canUseAssistant({ role: "staff", permissions: [P.VIEW_OWN_PROFILE] }), false);
  assert.equal(canUseAssistant({ role: "staff", permissions: [P.VIEW_OWN_PAYSLIPS] }), true);
  assert.equal(canUseAssistant({ role: "staff", permissions: [P.VIEW_OWN_DOCUMENTS] }), true);
  assert.equal(canUseAssistant(null), false);
});

test("suggested prompts: staff and supervisor see only own-data prompts, management keeps its own plus the new ones", () => {
  const own = ["Show my payslips", "My shifts this week", "Are my documents complete?"];
  assert.deepEqual(suggestionsFor(staff), own);
  assert.deepEqual(suggestionsFor(supervisor), own);
  const prompts = suggestionsFor(manager);
  for (const prompt of ["Check today's bookings", "Show reservation forecast", "Suggest staffing for this week", "Generate a report", ...own, "Staff shifts this week"]) assert.ok(prompts.includes(prompt), prompt);
  assert.deepEqual(suggestionsFor({ role: "staff", permissions: [P.VIEW_OWN_PAYSLIPS] }), ["Show my payslips"]);
  assert.deepEqual(suggestionsFor({ role: "manager", permissions: [] }), ["Check today's bookings", "Show reservation forecast", "Suggest staffing for this week", "Generate a report"]);
  assert.deepEqual(suggestionsFor(null), []);
});

test("allowlisted links and payslip PDFs are accepted", () => {
  assert.deepEqual(safeAction({ type: "link", label: "x", href: "/dashboard/personal-documents" }, staff), { kind: "link", href: "/dashboard/personal-documents", label: "Open Personal Documents" });
  assert.equal(safeAction({ type: "link", href: "/dashboard/payslips" }, staff).kind, "link");
  assert.deepEqual(safeAction({ type: "download", path: "/me/payslips/2026-10.pdf", filename: "evil.exe" }, staff), { kind: "payslip", userId: null, month: "2026-10", source: null });
  assert.deepEqual(safeAction({ type: "download", path: "/staff/12/payslips/2026-10.pdf?source=chat" }, manager), { kind: "payslip", userId: 12, month: "2026-10", source: "chat" });
  assert.deepEqual(safeAction({ type: "download", path: "/staff/12/payslips/2026-10.pdf" }, manager), { kind: "payslip", userId: 12, month: "2026-10", source: null });
});

test("everything else is rejected", () => {
  const rejected = [
    { type: "link", href: "https://evil.example/dashboard/payslips" },
    { type: "link", href: "//evil.example" },
    { type: "link", href: "javascript:alert(1)" },
    { type: "link", href: "/dashboard/payslips?next=https://evil.example" },
    { type: "link", href: "/dashboard/payslips/" },
    { type: "link", href: "/dashboard/staff" },
    { type: "link", href: "/dashboard/__proto__" },
    { type: "link" },
    { type: "download", path: "/me/payslips/2026-13.pdf" },
    { type: "download", path: "/me/payslips/2026-10.pdf?x=1" },
    { type: "download", path: "/me/payslips/../../admin.pdf" },
    { type: "download", path: "/me/documents/5/signed-url" },
    { type: "download", path: "https://evil.example/me/payslips/2026-10.pdf" },
    { type: "download", path: "/staff/0/payslips/2026-10.pdf" },
    { type: "download", path: "/staff/12/payslips/2026-10.pdf?source=other" },
    { type: "download", path: "/staff/12abc/payslips/2026-10.pdf" },
    { type: "download", path: "/api/me/payslips/2026-10.pdf" },
    { type: "download", path: 42 },
    { type: "open", href: "/dashboard/payslips" },
    { type: "download", url: "/me/payslips/2026-10.pdf" },
    "link", null, 7, [],
  ];
  for (const action of rejected) assert.equal(safeAction(action, manager), null, JSON.stringify(action));
});

test("a role cannot use another role's action, and missing permissions reject", () => {
  const staffPdf = { type: "download", path: "/staff/12/payslips/2026-10.pdf?source=chat" };
  assert.equal(safeAction(staffPdf, staff), null);
  assert.equal(safeAction(staffPdf, supervisor), null);
  assert.equal(safeAction({ type: "download", path: "/staff/12/payslips/2026-10.pdf", filename: "x" }, { ...manager, role: "supervisor" }), null);
  assert.equal(safeAction({ type: "link", href: "/dashboard/personal-documents" }, { role: "staff", permissions: [P.VIEW_OWN_PAYSLIPS] }), null);
  assert.equal(safeAction({ type: "download", path: "/me/payslips/2026-10.pdf" }, { role: "staff", permissions: [P.VIEW_OWN_DOCUMENTS] }), null);
  assert.equal(safeAction({ type: "link", href: "/dashboard/payslips" }, null), null);
});

test("safeActions drops bad entries, de-duplicates and caps the list", () => {
  const good = { type: "link", href: "/dashboard/payslips" };
  assert.equal(safeActions("nope", staff).length, 0);
  assert.equal(safeActions([good, good, { type: "link", href: "http://x" }], staff).length, 1);
  assert.equal(safeActions(Array.from({ length: 10 }, (_, i) => ({ type: "download", path: `/me/payslips/2026-0${(i % 9) + 1}.pdf` })), staff).length, 4);
});

test("pay replies are recognised for the notice", () => {
  assert.equal(isPayReply({ source: "my_payslips" }), true);
  assert.equal(isPayReply({ source: "staff_payslips" }), true);
  assert.equal(isPayReply({ actions: [{ type: "download" }] }), true);
  assert.equal(isPayReply({ source: "my_shifts" }), false);
  assert.equal(isPayReply({ source: "documents_redirect", actions: [{ type: "link" }] }), false);
});

test("holiday prompts and the Holiday Requests link need request_holiday", () => {
  const withHoliday = (user) => ({ ...user, permissions: [...user.permissions, P.REQUEST_HOLIDAY] });
  for (const user of [staff, supervisor, manager]) {
    assert.ok(suggestionsFor(withHoliday(user)).includes("Request a holiday"));
    assert.ok(suggestionsFor(withHoliday(user)).includes("My holiday requests"));
    assert.ok(!suggestionsFor(user).includes("Request a holiday"));
    assert.equal(safeAction({ type: "link", href: "/dashboard/holiday-requests" }, withHoliday(user)).label, "Open Holiday Requests");
    assert.equal(safeAction({ type: "link", href: "/dashboard/holiday-requests" }, user), null);
  }
});

// #88 P4b: deep links to the To decide tab need Management and decide_holiday_requests; the label is built from the id.
test("pending holiday deep links are allowed only for Management who may decide", () => {
  const decider = { ...manager, permissions: [...manager.permissions, P.DECIDE_HOLIDAY_REQUESTS] };
  const link = (href) => ({ type: "link", label: "Anything", href });
  assert.deepEqual(safeAction(link("/dashboard/holiday-requests?tab=decide&request=41"), decider), { kind: "link", href: "/dashboard/holiday-requests?tab=decide&request=41", label: "Review request #41" });
  assert.equal(safeAction(link("/dashboard/holiday-requests?tab=decide"), decider).label, "Open requests to decide");
  for (const user of [staff, supervisor, manager, { ...staff, permissions: [...staff.permissions, P.DECIDE_HOLIDAY_REQUESTS] }]) assert.equal(safeAction(link("/dashboard/holiday-requests?tab=decide&request=41"), user), null);
  for (const href of ["/dashboard/holiday-requests?tab=decide&request=0", "/dashboard/holiday-requests?tab=decide&request=4a", "/dashboard/holiday-requests?tab=decide&request=1&x=2", "https://evil.example/dashboard/holiday-requests?tab=decide"]) assert.equal(safeAction(link(href), decider), null, href);
});
