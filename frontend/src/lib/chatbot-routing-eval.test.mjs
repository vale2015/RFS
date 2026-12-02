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
