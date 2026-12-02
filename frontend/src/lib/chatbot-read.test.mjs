import assert from "node:assert/strict";
import test from "node:test";
import { classifyChatbotMessage, chatbotReadTarget, summarizeChatbotResult, validChatbotContext } from "./chatbot-read.mjs";

test("typed requests route to allowlisted restaurant operations", () => {
  for (const text of ["How is the weather?", "events from 2026-11-01 to 2026-11-07", "any concerts or sports nearby"]) assert.equal(classifyChatbotMessage(text).intent, "unknown");
  assert.equal(classifyChatbotMessage("show past reports").intent, "report_history");
  assert.deepEqual(classifyChatbotMessage("view report 23"), { intent: "report_detail", reportId: 23 });
  assert.deepEqual(classifyChatbotMessage("download report 23 csv"), { intent: "report_download", reportId: 23, format: "csv" });
  assert.deepEqual(classifyChatbotMessage("save report for 2026-11-29"), { intent: "report_save", date: "2026-11-29", days: 7 });
  assert.equal(classifyChatbotMessage("suspend staff member").intent, "staff");
  assert.equal(classifyChatbotMessage("show report for 2026-11-29").intent, "report");
  assert.equal(classifyChatbotMessage("Check today's bookings").intent, "bookings_today");
  assert.equal(classifyChatbotMessage("Show reservation forecast").intent, "reservation_forecast");
  assert.equal(classifyChatbotMessage("Suggest staffing for this week").intent, "staffing_forecast");
  assert.deepEqual(classifyChatbotMessage("generate a 10-day report for 2026-06-15"), { intent: "report", date: "2026-06-15", days: 10 });
  assert.deepEqual(classifyChatbotMessage("save 10-day report for 2026-06-15"), { intent: "report_save", date: "2026-06-15", days: 10 });
  assert.deepEqual(classifyChatbotMessage("download 10-day report for 2026-06-15 as pdf"), { intent: "report_download_fresh", date: "2026-06-15", days: 10, format: "pdf" });
  assert.deepEqual(classifyChatbotMessage("generate a 10 day report for 2026-06-15"), { intent: "report", date: "2026-06-15", days: 10 });
});

test("fresh-chat commands are bounded and never absorb ordinary restaurant requests", () => {
  for (const text of ["new chat", "start a new chat", "start a brand new chat", "Clear this chat!", "reset conversation", "PLEASE CREATE A NEW CHAT."]) {
    assert.deepEqual(classifyChatbotMessage(text), { intent: "new_chat" });
  }
  assert.deepEqual(chatbotReadTarget({ intent: "new_chat" }), { reset: true });
  assert.equal(classifyChatbotMessage("How do I start a new chat for staff?").intent, "staff");
  assert.equal(classifyChatbotMessage("new chat for reports").intent, "report");
});

test("invalid dates and excessive input are rejected", () => {
  assert.match(classifyChatbotMessage("report 2026-02-30").error, /valid date/);
  assert.match(classifyChatbotMessage("a".repeat(501)).error, /500/);
});

test("follow-up report requests use only validated client context", () => {
  const context = validChatbotContext({ last_report_date: "2026-11-29", last_report_days: 10, last_report_id: 23 });
  assert.deepEqual(classifyChatbotMessage("save it", context), { intent: "report_save", date: "2026-11-29", days: 10 });
  assert.deepEqual(classifyChatbotMessage("download it as pdf", context), { intent: "report_download", reportId: 23, format: "pdf" });
  assert.equal(validChatbotContext({ last_report_id: "../../admin" }), null);
});

test("backend targets are fixed to known protected routes", () => {
  for (const intent of ["weather", "events"]) assert.equal(chatbotReadTarget({ intent }).path, undefined);
  assert.deepEqual(chatbotReadTarget({ intent: "bookings_today" }), { path: "/booking/today-summary", method: "GET" });
  assert.deepEqual(chatbotReadTarget({ intent: "reservation_forecast" }), { path: "/demand/forecast?days=7", method: "GET" });
  assert.deepEqual(chatbotReadTarget({ intent: "staffing_forecast" }), { path: "/staff-cost/", method: "GET" });
  assert.deepEqual(chatbotReadTarget({ intent: "staff" }), { workspace: "staff", search: "" });
  assert.deepEqual(classifyChatbotMessage("find staff Alex Example"), { intent: "staff", search: "Alex Example" });
  assert.deepEqual(chatbotReadTarget({ intent: "report_download", reportId: 4, format: "pdf" }), { download: "saved", reportId: 4, format: "pdf" });
  assert.deepEqual(chatbotReadTarget({ intent: "report", days: 7 }), { resolve: "choose_report_date", intent: "report", days: 7, format: undefined });
});

test("answers use source values", () => {
  const saved = summarizeChatbotResult({ intent: "report_save", date: "2026-11-29" }, { report: { id: 9 } });
  assert.match(saved.text, /2026-11-29/);
  const bookings = summarizeChatbotResult({ intent: "bookings_today" }, { date: "2026-10-30", booking_count: 1, booked_covers: 3, bookings: [{ booking_time: "18:00:00", party_size: 3, booking_type: "advance" }] });
  assert.match(bookings.text, /1 booking for 3 booked covers/);
  const forecast = summarizeChatbotResult({ intent: "reservation_forecast" }, { forecast: [{ date: "2026-10-31", predicted_total_covers: 42 }] });
  assert.match(forecast.text, /42 covers/);
  const staffing = summarizeChatbotResult({ intent: "staffing_forecast" }, [{ forecast_date: "2026-10-31", required_staff: 2 }, { forecast_date: "2026-10-31", required_staff: 3 }]);
  assert.match(staffing.text, /5 staff/);
});
