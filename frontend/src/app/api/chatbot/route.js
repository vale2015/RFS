import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { verifyChatbotUser } from "@/lib/chatbot-access.mjs";
import { buildSelfServiceIntent, helpText, intentAllowed, REFUSAL_TEXT, runSelfService, SELF_SERVICE_INTENTS } from "@/lib/chatbot-self-service.mjs";
import { classifyChatbotMessage, chatbotReadTarget, summarizeChatbotResult, validChatbotContext } from "@/lib/chatbot-read.mjs";
import { detectSensitiveInput, SENSITIVE_INPUT_CATEGORY, SENSITIVE_INPUT_REPLY } from "@/lib/sensitive-input.mjs";
import { classifyWithCloudflare, cloudflareModelAvailable, taskSignals, modelFailureDiagnostics } from "@/lib/chatbot-model.mjs";

function reply(body, status) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

async function chatbotAccess() {
  const token = (await cookies()).get("rfs_session")?.value;
  const access = await verifyChatbotUser({ token, backendApiUrl: process.env.BACKEND_API_URL });
  return { ...access, token };
}

async function backendRequest(token, target) {
  const response = await fetch(`${process.env.BACKEND_API_URL.replace(/\/$/, "")}${target.path}`, {
    method: target.method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(target.body ? { "Content-Type": "application/json" } : {}) },
    body: target.body ? JSON.stringify(target.body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(target.method === "POST" ? 25000 : 15000),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    return { error: body?.error?.message || body?.message || "That request is unavailable right now.", status: response.status, retryAfter: response.headers.get("retry-after") };
  }
  return { body };
}

export async function GET() {
  const access = await chatbotAccess();
  if (access.status !== 200) return reply({ error: access.error }, access.status);
  return reply({ conversation_enabled: true, model_enabled: access.role === "manager" && cloudflareModelAvailable() }, 200);
}

export async function POST(request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return reply({ error: "Invalid request origin." }, 403);
  }

  const access = await chatbotAccess();
  if (access.status !== 200) return reply({ error: access.error }, access.status);
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.startsWith("application/json")) return reply({ error: "Send a JSON message." }, 415);
  const bodySize = Number(request.headers.get("content-length") || 0);
  if (bodySize > 2048) return reply({ error: "Message is too long." }, 413);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.message !== "string" || JSON.stringify(body).length > 2048 || Object.keys(body).some((key) => !["message", "context"].includes(key))) {
    return reply({ error: "A message is required." }, 400);
  }
  const context = body.context == null ? null : validChatbotContext(body.context);
  if (body.context != null && !context) return reply({ error: "Invalid conversation context." }, 400);

  // #81 P5 guard: personal values in free text stop here, before classification, the AI model, the staff
  // search or any backend call. The reply never echoes the message and nothing is logged.
  if (detectSensitiveInput(body.message, { staffDraft: context?.staff_draft === true })) {
    return reply({ text: SENSITIVE_INPUT_REPLY, category: SENSITIVE_INPUT_CATEGORY, workspace: "staff" }, 200);
  }

  // #88 P4b: pending-holiday phrasing routes to the Management list only for a user who may decide; others keep their P4a routes.
  let intent = classifyChatbotMessage(body.message, context, { decideHoliday: intentAllowed(access, "holiday_pending") });
  if (intent.error) return reply({ error: intent.error }, 400);
  // #85 default deny: the intent must be allowed for this user's role and permissions before anything else happens.
  // A refusal makes no backend call and names no other person.
  const refuse = () => reply({ text: REFUSAL_TEXT, category: "not_permitted" }, 200);
  if (!intentAllowed(access, intent.intent)) return refuse();
  if (intent.intent === "new_chat") return reply({ reset: true }, 200);
  // The AI model is Management-only (its budget route needs a Management permission) and only ever labels a message.
  if (intent.intent === "unknown" && access.role === "manager" && cloudflareModelAvailable()) {
    if (taskSignals(body.message)) {
      let budget;
      try { budget = await backendRequest(access.token, { path: "/staff/chat-model-budget", method: "POST", body: {} }); }
      catch { return reply({ text: "AI interpretation is unavailable. Try a direct restaurant request.", category: "budget_unavailable" }, 200); }
      if (!budget.body?.allowed) {
        const response = reply({ text: "AI interpretation is temporarily limited. Try a direct request for reports, bookings or staffing.", category: budget.status === 429 ? "budget_exhausted" : "budget_unavailable" }, 200);
        if (budget.retryAfter && /^\d{1,6}$/.test(budget.retryAfter)) response.headers.set("Retry-After", budget.retryAfter);
        return response;
      }
      try {
        const label = await classifyWithCloudflare(taskSignals(body.message));
        // The label is accepted only if this role may use it. Parameters come from the local parser, never the model.
        if (!intentAllowed(access, label)) return refuse();
        intent = SELF_SERVICE_INTENTS.includes(label) ? buildSelfServiceIntent(label, body.message) : { intent: label };
        // A label can be rewritten when another person is named (#91); the rewritten intent needs its own permission.
        if (!intentAllowed(access, intent.intent)) return refuse();
      }
      catch (error) {
        const diagnostics = modelFailureDiagnostics(error);
        const category = diagnostics.category;
        console.warn("chatbot_model_failure", diagnostics);
        return reply({ text: "AI interpretation is temporarily unavailable. Try asking directly for reports or staff management.", category }, 200);
      }
    }
  }

  if (SELF_SERVICE_INTENTS.includes(intent.intent)) {
    const outcome = await runSelfService(intent, (target) => backendRequest(access.token, target));
    return reply(outcome.body, outcome.status || 200);
  }
  if (intent.intent === "unknown" && access.role !== "manager") return reply({ text: helpText(access) }, 200);

  let target = chatbotReadTarget(intent);
  if (target.resolve === "choose_report_date") {
    const action = target.intent === "report_save" ? "save" : target.intent === "report_download_fresh" ? "download" : "generate";
    return reply({
      text: `Choose a date in the calendar below to ${action} your report. You can also type a date as YYYY-MM-DD.`,
      date_picker: { intent: target.intent, days: target.days, format: target.format || null },
    }, 200);
  }
  if (target.error) return reply({ error: target.error }, 400);
  if (target.prompt) return reply({ text: target.prompt }, 200);
  if (target.workspace) return reply({ text: target.search ? `I searched staff accounts for “${target.search}” in the secure workspace below.` : "I can manage staff here. Use the secure workspace below to review accounts or make a change; each change stays within the chat and uses the app's permission checks.", workspace: "staff", search: target.search }, 200);
  if (target.download) return reply({ text: "Preparing your report download here in the chat.", download: target }, 200);

  try {
    const result = await backendRequest(access.token, target);
    if (result.error) return reply({ error: result.error }, result.status);
    return reply(summarizeChatbotResult(intent, result.body), 200);
  } catch {
    return reply({ error: "The restaurant service is unavailable right now. Please try again." }, 503);
  }
}
