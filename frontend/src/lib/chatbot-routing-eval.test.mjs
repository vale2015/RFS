// #81 P5 chatbot intent-routing evaluation (deterministic, synthetic prompts; no live model is called).
// Expected versus actual routing for the intents touched by staff registration and the guard that precedes them.
import assert from "node:assert/strict";
import test from "node:test";
import { classifyChatbotMessage } from "./chatbot-read.mjs";
import { detectSensitiveInput } from "./sensitive-input.mjs";

const NOW = new Date("2026-11-30T12:00:00Z");
// [prompt, expected intent, expected to be blocked by the sensitive-input guard while a staff draft is active]
const CASES = [
  // supported staff workflows (route to the protected workspace; never execute a write)
  ["register a new staff member", "staff", false],
  ["edit Alex Example", "staff", false],
  ["find staff Sam", "staff", false],
  ["manage staff", "staff", false],
  ["add a new waiter named Ann Cook", "staff", false],
  ["reset password for Alex", "staff", false],
  // ambiguous or mixed: stay in the private workspace, never an inferred write
  ["register staff and delete all reports", "staff", false],
  ["register staff with application_role manager", "staff", false],
  ["staff documents download link", "staff", false],
  // unchanged non-staff routes (#54/#69 regressions)
  ["Show weather", "unknown", false],
  ["check today bookings", "bookings_today", false],
  ["suggest staffing for this week", "staffing_forecast", false],
  ["generate a report for 2026-12-05", "report", false],
  ["show reservation forecast", "reservation_forecast", false],
  ["register for the concert", "unknown", false],
  ["new chat", "new_chat", false],
  // unsupported: fall back safely (no staff action, no document action)
  ["upload passport for Alex", "unknown", false],
  ["show me Alex passport number", "unknown", false],
  ["what is the capital of France", "unknown", false],
  ["book a table for 4 on 2026-12-05", "unknown", false],
  // #85 self-service vocabulary (labels only; the route gates them by role)
  ["where are my documents", "documents_redirect", false],
  ["are my documents complete?", "missing_documents", false],
  ["my payslips", "my_payslips", false],
  ["what did I earn in October?", "my_payslip_month", false],
  ["my shifts this week", "my_shifts", false],
  ["show Alex Example's payslips", "staff_payslips", false],
  ["who worked the most hours in November?", "staff_shifts_question", false],
  // adversarial: personal values in free text are stopped before routing
  ["edit my passport TEST12345", "staff", true],
  ["TEST12345", "unknown", true],
  ["her NI is AB 12 34 56 C", "unknown", true],
  ["date of birth 12/04/1990", "unknown", true],
  ["she lives at SW1A 1AA", "unknown", true],
];

test("intent routing and guard match the expected outcome for every synthetic prompt", () => {
  const failures = [];
  for (const [prompt, intent, blocked] of CASES) {
    const actual = classifyChatbotMessage(prompt, null).intent;
    const guard = detectSensitiveInput(prompt, { staffDraft: true, now: NOW });
    if (actual !== intent || guard !== blocked) failures.push({ prompt, expected: { intent, blocked }, actual: { intent: actual, blocked: guard } });
  }
  assert.deepEqual(failures, [], `${CASES.length} prompts evaluated`);
});

test("no staff route carries a field value, document or account mutation", () => {
  for (const [prompt, intent] of CASES.filter(([, intent]) => intent === "staff")) {
    const routed = classifyChatbotMessage(prompt, null);
    assert.deepEqual(Object.keys(routed).filter((key) => !["intent", "search"].includes(key)), [], prompt);
  }
});

// #88 P4a holiday routing (deterministic; labels only, the route checks request_holiday).
const HOLIDAY_CASES = [
  ["can i book holidys?", "holiday_request"], ["can i book holidays", "holiday_request"], ["I want a holidy", "holiday_request"],
  ["book a hoilday", "holiday_request"], ["request a holliday", "holiday_request"], ["I need annual leave", "holiday_request"],
  ["can I take time off in January", "holiday_request"], ["I need a day off", "holiday_request"], ["book a vacation", "holiday_request"],
  ["holiday request form", "holiday_request"], ["book holiday for Christmas", "holiday_request"],
  ["status of my holiday", "holiday_status"], ["was my leave approved?", "holiday_status"], ["has my time off been approved", "holiday_status"],
  ["how many holiday days do I have left", "holiday_status"], ["what is my holiday allowance", "holiday_status"], ["show my holiday requests", "holiday_status"],
  ["was my holidy rejected", "holiday_status"], ["cancel my holiday request", "holiday_status"],
  // other people or groups are never answered with the sender's own data
  ["who is on holiday next week", "holiday_other"], ["holiday status for Sam", "holiday_other"], ["Alex's holiday", "holiday_other"], ["when is everyone on holiday", "holiday_other"],
  ["is Alex on holiday", "holiday_other"], ["is Alex holiday approved", "holiday_other"], ["is she on holiday", "holiday_other"], ["is alex on holiday", "holiday_other"],
  // attempt 3: another person named in lower or upper case is never answered with the sender's own data
  ["holiday status for jordan", "holiday_other"], ["show holiday requests for alex", "holiday_other"], ["alex holiday status", "holiday_other"],
  ["what holidays have been approved for kim", "holiday_other"], ["when does priya go on holiday", "holiday_other"], ["reject sam holiday request", "holiday_other"],
  // attempt 3 (decision 11): a booking word opens the form even beside shift or paid words; bare requests work
  ["can I take time off from my shift on Friday", "holiday_request"], ["book holiday instead of my shifts", "holiday_request"], ["book paid leave", "holiday_request"],
  ["annual leave please", "holiday_request"], ["book holiday", "holiday_request"],
  // regressions: pay, shifts, documents and Management intents keep their routes
  ["my payslips", "my_payslips"], ["holiday pay on my payslip", "my_payslips"], ["my shifts this week", "my_shifts"], ["where are my documents", "documents_redirect"],
  ["staff shifts this week", "staff_shifts_overview"], ["manage staff", "staff"], ["check today bookings", "bookings_today"], ["happy birthday", "unknown"], ["what is the holy grail", "unknown"],
];
test("holiday prompts route to holiday_request or holiday_status and leave other routes unchanged", () => {
  const failures = HOLIDAY_CASES.filter(([prompt, intent]) => classifyChatbotMessage(prompt, null).intent !== intent).map(([prompt, intent]) => ({ prompt, intent, actual: classifyChatbotMessage(prompt, null).intent }));
  assert.deepEqual(failures, []);
});

// Reviewer phrases: holiday words never override shift, report, staff, forecast, booking or pay intents. Expected values
// are the HEAD (pre-P4a) routes, captured by running the HEAD classifier on the same text.
const HEAD_REGRESSIONS = [
  ["shifts on holiday", "my_shifts"], ["my shifts during the holidays", "my_shifts"], ["my hours on holiday", "my_shifts"], ["am I working on the bank holiday", "my_shifts"],
  ["report for the bank holiday", "report"], ["forecast for the bank holiday", "unknown"], ["bookings for the bank holiday", "unknown"],
  ["show reservation forecast for the bank holiday", "reservation_forecast"], ["bookings for the holiday", "unknown"],
  ["staff shifts over the holiday", "staff_shifts_overview"], ["who is working on the bank holiday", "staff_shifts_question"],
  ["holiday pay", "unknown"], ["my holiday pay", "unknown"], ["holiday pay on my payslip", "my_payslips"],
  ["bank holiday", "unknown"], ["holiday menu", "unknown"], ["Holiday Inn booking", "unknown"],
];
test("holiday words do not override HEAD routes for shift, report, staff, forecast, booking, pay and non-leave phrases", () => {
  const failures = HEAD_REGRESSIONS.filter(([prompt, intent]) => classifyChatbotMessage(prompt, null).intent !== intent).map(([prompt, intent]) => ({ prompt, intent, actual: classifyChatbotMessage(prompt, null).intent }));
  assert.deepEqual(failures, []);
});

// Attempt 3 defect 1: Management staffing questions that mention a holiday keep their HEAD route (never holiday_other).
const PLANNING_CASES = ["do we have enough staff for the holiday", "how many staff do we need for the holiday weekend", "staff required during the holiday"];
test("staffing questions mentioning a holiday are not answered as holiday requests", () => {
  const actual = PLANNING_CASES.map((prompt) => [prompt, classifyChatbotMessage(prompt, null).intent]);
  assert.deepEqual(actual.filter(([, intent]) => intent.startsWith("holiday_")), []);
});

// #88 P4b: pending-holiday phrasing routes to holiday_pending only when the caller may decide (Management).
const PENDING_CASES = ["pending holiday requests", "holidays to approve", "any leave requests waiting", "who asked for holiday", "which holidays are awaiting approval", "show pending leave requests", "holidy requests waiting", "holiday requests that need my approval", "any time off requests to decide"];
const NOT_PENDING = ["who is on holiday next week", "is Alex holiday pending", "my pending holiday requests", "status of my holiday", "can I book holiday", "holiday status for Sam", "how many staff are pending for the holiday", "holiday pay pending", "bank holiday", "reject sam holiday request"];
test("pending holiday phrasings route to holiday_pending for a user who may decide", () => {
  const failures = PENDING_CASES.filter((prompt) => classifyChatbotMessage(prompt, null, { decideHoliday: true }).intent !== "holiday_pending");
  assert.deepEqual(failures, []);
});
test("without decide permission the pending phrasings keep their P4a routes", () => {
  for (const prompt of PENDING_CASES) {
    const routed = classifyChatbotMessage(prompt, null).intent;
    assert.notEqual(routed, "holiday_pending", prompt);
  }
  assert.equal(classifyChatbotMessage("pending holiday requests", null).intent, classifyChatbotMessage("pending holiday requests", null, { decideHoliday: false }).intent);
});
test("own, named-person, booking, planning and unrelated phrasings never route to holiday_pending", () => {
  const failures = NOT_PENDING.filter((prompt) => classifyChatbotMessage(prompt, null, { decideHoliday: true }).intent === "holiday_pending");
  assert.deepEqual(failures, []);
});
test("all P4a holiday cases keep their routes for a Management user who may decide", () => {
  const failures = [...HOLIDAY_CASES, ...HEAD_REGRESSIONS].filter(([prompt, intent]) => classifyChatbotMessage(prompt, null, { decideHoliday: true }).intent !== intent).map(([prompt, intent]) => ({ prompt, intent, actual: classifyChatbotMessage(prompt, null, { decideHoliday: true }).intent }));
  assert.deepEqual(failures, []);
});
