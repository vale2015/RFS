import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { cookies } from "next/headers";
import { GET, POST } from "./route";
import { classifyWithCloudflare, cloudflareModelAvailable } from "@/lib/chatbot-model.mjs";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/chatbot-model.mjs", async (importOriginal) => ({ ...(await importOriginal()), classifyWithCloudflare: vi.fn(), cloudflareModelAvailable: vi.fn(() => false) }));

const backendUrl = "https://backend.example/api";
const ok = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: new Headers(), json: async () => body });

beforeEach(() => {
  process.env.BACKEND_API_URL = backendUrl;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;
  cloudflareModelAvailable.mockReturnValue(false);
  cookies.mockResolvedValue({ get: () => ({ value: "session-token" }) });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ok({ user: { id: 7, role: "manager" } })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete process.env.BACKEND_API_URL;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;
});

function message(value, origin = "https://app.example") {
  return new Request("https://app.example/api/chatbot", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ message: value }),
  });
}

test("signed-out and non-manager requests cannot use the assistant", async () => {
  cookies.mockResolvedValueOnce({ get: () => undefined });
  expect((await GET()).status).toBe(401);
  fetch.mockResolvedValueOnce(ok({ user: { id: 8, role: "supervisor" } }));
  expect((await POST(message("manage staff"))).status).toBe(403);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("cross-origin POST is rejected before authentication or a business request", async () => {
  const response = await POST(message("manage staff", "https://other.example"));
  expect(response.status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});

test("opening chat verifies the manager and makes no backend call for weather or events", async () => {
  fetch.mockResolvedValueOnce(ok({ user: { id: 7, role: "manager" } }));
  const response = await GET();
  const body = await response.json();
  expect(response.status).toBe(200);
  expect(body).toEqual({ conversation_enabled: true, model_enabled: false });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test.each(["How is the weather?", "events this weekend", "what concerts are on 2026-12-05"])("%s gets the unknown reply with no business call", async (text) => {
  const response = await POST(message(text));
  const body = await response.json();
  expect(response.status).toBe(200);
  expect(body.text).not.toMatch(/weather|event/i);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("staff request opens in-chat workspace and never sends staff data to the model", async () => {
  const response = await POST(message("manage staff"));
  expect(response.status).toBe(200);
  expect((await response.json()).workspace).toBe("staff");
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("unknown PII without local task signals never reserves a budget or calls the provider", async () => {
  cloudflareModelAvailable.mockReturnValue(true);
  await POST(message("Alice alex@example.test +447700900001 yes"));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(classifyWithCloudflare).not.toHaveBeenCalled();
});

test("every provider call reserves a durable budget first and receives only task constants", async () => {
  cloudflareModelAvailable.mockReturnValue(true);
  fetch.mockResolvedValueOnce(ok({ user: { id: 7, role: "manager" } }));
  fetch.mockResolvedValueOnce(ok({ allowed: true }));
  classifyWithCloudflare.mockResolvedValueOnce("unknown");
  await POST(message("weekly summary Alice alex@example.test +447700900001"));
  expect(fetch.mock.calls[1][0]).toBe(`${backendUrl}/staff/chat-model-budget`);
  expect(fetch.mock.calls[1][1]).toMatchObject({ method: "POST", body: "{}", headers: expect.objectContaining({ Authorization: "Bearer session-token" }) });
  expect(classifyWithCloudflare).toHaveBeenCalledWith("report");
});

test("budget refusal prevents inference and forwards a bounded retry delay", async () => {
  cloudflareModelAvailable.mockReturnValue(true);
  fetch.mockResolvedValueOnce(ok({ user: { id: 7, role: "manager" } }));
  fetch.mockResolvedValueOnce({ ...ok({ error: { message: "Limited" } }, 429), headers: new Headers({ "Retry-After": "60" }) });
  const result = await POST(message("weekly summary"));
  expect((await result.json()).category).toBe("budget_exhausted");
  expect(result.headers.get("Retry-After")).toBe("60");
  expect(classifyWithCloudflare).not.toHaveBeenCalled();
});

test("model failure reports an enumerated diagnostic without leaking provider error text", async () => {
  cloudflareModelAvailable.mockReturnValue(true);
  fetch.mockResolvedValueOnce(ok({ user: { id: 7, role: "manager" } }));
  fetch.mockResolvedValueOnce(ok({ allowed: true }));
  process.env.CLOUDFLARE_ACCOUNT_ID = ` \n${"a".repeat(32)} `;
  process.env.CLOUDFLARE_API_TOKEN = ' \n"synthetic-private-token" ';
  classifyWithCloudflare.mockRejectedValueOnce({ statusCode: 403, message: "secret provider token", url: "secret-url", responseHeaders: { authorization: "secret-header" }, responseBody: JSON.stringify({ errors: [{ code: 10000, message: "secret-response-body" }, { code: "secret-code" }], error: { code: 9106 } }) });
  const logger = vi.spyOn(console, "warn").mockImplementation(() => {});
  const result = await POST(message("weekly summary"));
  const body = await result.json();
  expect(body.category).toBe("provider_auth");
  expect(JSON.stringify(body)).not.toContain("secret");
  expect(logger).toHaveBeenCalledWith("chatbot_model_failure", {
    category: "provider_auth", http_status: 403, cloudflare_error_codes: [10000, 9106],
    configuration: { account_id_expected_shape: true, account_id_outer_whitespace: true, token_outer_whitespace: true, account_id_outer_quotes: false, token_outer_quotes: true },
  });
  expect(JSON.stringify(logger.mock.calls)).not.toMatch(/secret-|synthetic-private-token|a{32}/);
  expect(body).not.toHaveProperty("http_status");
  expect(body).not.toHaveProperty("configuration");
  expect(body).not.toHaveProperty("cloudflare_error_codes");
  logger.mockRestore();
});

test("fresh-chat command resets after manager verification without a model or business API call", async () => {
  cloudflareModelAvailable.mockReturnValue(true);
  const response = await POST(message("start a brand new chat"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ reset: true });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(classifyWithCloudflare).not.toHaveBeenCalled();
});

test("fresh-chat command remains manager-only", async () => {
  cookies.mockResolvedValueOnce({ get: () => undefined });
  expect((await POST(message("new chat"))).status).toBe(401);
  fetch.mockResolvedValueOnce(ok({ user: { id: 8, role: "staff" } }));
  expect((await POST(message("reset conversation"))).status).toBe(403);
  expect(classifyWithCloudflare).not.toHaveBeenCalled();
});

test("report request calls the protected backend with server-side session", async () => {
  fetch.mockResolvedValueOnce(ok({ user: { id: 7, role: "manager" } }));
  fetch.mockResolvedValueOnce(ok({ metadata: { selected_date: "2026-11-29", currency: "GBP" }, summary: { forecasted_covers: 50, open_days: 7 }, financials: { estimated_labour_cost: 500 } }));
  const response = await POST(message("report for 2026-11-29"));
  expect(response.status).toBe(200);
  expect((await response.json()).text).toContain("50 forecast covers");
  expect(fetch.mock.calls[1][0]).toContain("/reports/management?");
  expect(fetch.mock.calls[1][1].headers.Authorization).toBe("Bearer session-token");
});

test("10-day report generation, save and download keep the selected horizon", async () => {
  fetch.mockResolvedValueOnce(ok({ user: { id: 7, role: "manager" } }));
  fetch.mockResolvedValueOnce(ok({ metadata: { selected_date: "2026-06-15", days_ahead: 10, currency: "GBP" }, summary: { forecasted_covers: 50, open_days: 10 }, financials: { estimated_labour_cost: 500 } }));
  const generated = await POST(message("generate a 10-day report for 2026-06-15"));
  expect(generated.status).toBe(200);
  expect(fetch.mock.calls[1][0]).toContain("days_ahead=10");

  fetch.mockResolvedValueOnce(ok({ user: { id: 7, role: "manager" } }));
  fetch.mockResolvedValueOnce(ok({ report: { id: 8 } }));
  const saved = await POST(message("save 10-day report for 2026-06-15"));
  expect(saved.status).toBe(200);
  expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({ selected_date: "2026-06-15", days_ahead: 10 });

  fetch.mockResolvedValueOnce(ok({ user: { id: 7, role: "manager" } }));
  const download = await POST(message("download 10-day report for 2026-06-15 as pdf"));
  expect(download.status).toBe(200);
  expect((await download.json()).download).toEqual({ download: "fresh", selectedDate: "2026-06-15", days: 10, format: "pdf" });
  expect(fetch).toHaveBeenCalledTimes(5);
});

test("undated report asks for a calendar choice without model or backend report calls", async () => {
  cloudflareModelAvailable.mockReturnValue(true);
  const response = await POST(message("generate a report"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    text: "Choose a date in the calendar below to generate your report. You can also type a date as YYYY-MM-DD.",
    date_picker: { intent: "report", days: 7, format: null },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(classifyWithCloudflare).not.toHaveBeenCalled();
});

test("today's bookings use a bounded, protected backend summary", async () => {
  fetch.mockResolvedValueOnce(ok({ user: { id: 7, role: "manager" } }));
  fetch.mockResolvedValueOnce(ok({ date: "2026-10-30", booking_count: 2, booked_covers: 5, bookings: [] }));
  const response = await POST(message("Check today's bookings"));
  expect(response.status).toBe(200);
  expect((await response.json()).text).toContain("2 bookings for 5 booked covers");
  expect(fetch.mock.calls[1][0]).toBe(`${backendUrl}/booking/today-summary`);
});

// ---- #81 P5: sensitive-input guard (plan section 2.7) -------------------------------------------------

function withContext(value, context) {
  return new Request("https://app.example/api/chatbot", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://app.example" },
    body: JSON.stringify({ message: value, context }),
  });
}

const BLOCKED_REPLY = "For privacy, enter personal details in the secure staff fields below, not in the chat message.";
const always = [
  ["a passport number near the word passport", "my passport is TEST12345"],
  ["a bare passport number", "TEST12345"],
  ["a number near document number", "document number 123456789"],
  ["a National Insurance number", "AB 12 34 56 C"],
  ["a National Insurance number without spaces", "ab123456c"],
  ["a passport number with full-width characters", "ＴＥＳＴ１２３４５"],
  ["a passport number split by a zero-width space", "TEST​12345"],
];
const draftOnly = [
  ["a dd/mm/yyyy date of birth", "12/04/1990"],
  ["a yyyy-mm-dd date of birth", "1990-04-12"],
  ["a dd-mm-yyyy date of birth", "12-04-1990"],
  ["a dd.mm.yyyy date of birth", "12.04.1990"],
  ["a spelled-out date of birth", "12 April 1990"],
  ["a date of birth with a zero-width space", "12​/04/1990"],
  ["a UK postcode", "SW1A 1AA"],
  ["a UK postcode without a space", "sw1a1aa"],
  ["a postcode inside a sentence", "she is based near E1 6AN now"],
];

test.each([...always, ...draftOnly])("the guard blocks %s before any model or backend call", async (_label, text) => {
  cloudflareModelAvailable.mockReturnValue(true);
  const spies = ["log", "info", "warn", "error", "debug"].map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
  const response = await POST(withContext(text, { staff_draft: true }));
  const body = await response.json();
  expect(response.status).toBe(200);
  expect(body).toEqual({ text: BLOCKED_REPLY, category: "sensitive_input_blocked", workspace: "staff" });
  expect(JSON.stringify(body)).not.toContain(text.replace(/​/g, "").slice(-6));
  expect(classifyWithCloudflare).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1); // manager verification only; no staff search, budget or business call
  spies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  spies.forEach((spy) => spy.mockRestore());
});

test.each([
  ["a postcode after lives at", "she lives at E1 6AN now"],
  ["a date of birth after born", "he was born 12/04/1990"],
  ["a date of birth after DOB", "dob 1-Feb-1990"],
])("without the draft flag a personal-detail cue still blocks %s", async (_label, text) => {
  const response = await POST(withContext(text, { staff_draft: false }));
  expect((await response.json()).category).toBe("sensitive_input_blocked");
  expect(classifyWithCloudflare).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1); // manager verification only
});

test.each(draftOnly)("without the draft flag the guard does not block %s", async (_label, text) => {
  fetch.mockResolvedValue(ok({ user: { id: 7, role: "manager" }, success: true, data: {} }));
  const body = await (await POST(withContext(text, { staff_draft: false }))).json().catch(() => ({}));
  expect(body.category).not.toBe("sensitive_input_blocked");
});

test.each([
  ["a booking date", "book a table for 4 on 2026-12-05"],
  ["a staff search", "find staff Sam"],
  ["a report date", "report for 01/11/2026"],
  ["a rota request", "rota for next week"],
  ["a recent date written in words", "bookings on 5 December 2026"],
  ["a short code", "table A12"],
])("the guard leaves %s on its normal route even while a staff draft is active", async (_label, text) => {
  fetch.mockResolvedValue(ok({ user: { id: 7, role: "manager" }, success: true, data: {} }));
  const response = await POST(withContext(text, { staff_draft: true }));
  const body = await response.json().catch(() => ({}));
  expect(body.category).not.toBe("sensitive_input_blocked");
});

test.each([
  ["a report id", "show report id 123456"],
  ["a saved report download", "download report id 1234567 as pdf"],
  ["a bare report number", "show report 123456"],
])("the guard allows %s introduced as a report reference", async (_label, text) => {
  fetch.mockResolvedValue(ok({ user: { id: 7, role: "manager" }, success: true, data: {} }));
  const body = await (await POST(withContext(text, { staff_draft: false }))).json().catch(() => ({}));
  expect(body.category).not.toBe("sensitive_input_blocked");
});

test.each([
  ["a spaced passport", "his passport is 1234 5678 9"],
  ["a passport beside a report word", "passport report 123456789"],
  ["a look-alike letter National Insurance number", "АВ123456С"],
  ["a US-style date of birth", "born 03/25/1990"],
  ["a postcode with extra spaces", "SW1A    1AA"],
])("the guard blocks %s", async (_label, text) => {
  const response = await POST(withContext(text, { staff_draft: true }));
  expect((await response.json()).category).toBe("sensitive_input_blocked");
});

test("the staff_draft context flag must be a strict boolean", async () => {
  for (const flag of ["true", 1, null, {}]) {
    expect((await POST(withContext("hello", { staff_draft: flag }))).status).toBe(400);
  }
  expect((await POST(withContext("hello", { staff_draft: false }))).status).not.toBe(400);
});

test("staff field values and documents never reach the AI model", async () => {
  cloudflareModelAvailable.mockReturnValue(true);
  classifyWithCloudflare.mockResolvedValue("unknown");
  fetch.mockResolvedValue(ok({ user: { id: 7, role: "manager" }, allowed: true }));
  await POST(withContext("what shift suits my new hire Ann Cook of TEST12345 tomorrow", { staff_draft: true }));
  for (const call of classifyWithCloudflare.mock.calls) expect(JSON.stringify(call)).not.toMatch(/TEST12345|Ann Cook/);
  expect(fetch.mock.calls.some(([url]) => /signed-url|\/documents/.test(String(url)))).toBe(false);
});
