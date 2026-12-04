// #85 P3: allowlist for the structured reply actions the chatbot API returns. The reply text and labels are never
// trusted: an action is accepted only when its target matches one of the exact shapes below and the signed-in user holds
// the permission for it. Anything else returns null and is never rendered as a link or button.
import { PERMISSIONS, ROLES } from "./permissions.js";

// Same wording as DEMO_NOTICE in chatbot-self-service.mjs (a test keeps the two equal); kept here so the browser
// bundle does not import the server-side intent classifier.
export const PAY_DEMO_NOTICE = "Demonstration payslip, not a legal document.";

export const LINK_TARGETS = Object.freeze({
  "/dashboard/personal-documents": { label: "Open Personal Documents", permission: PERMISSIONS.VIEW_OWN_DOCUMENTS },
  "/dashboard/payslips": { label: "Open Payslips", permission: PERMISSIONS.VIEW_OWN_PAYSLIPS },
  "/dashboard/holiday-requests": { label: "Open Holiday Requests", permission: PERMISSIONS.REQUEST_HOLIDAY },
});

const MONTH = String.raw`(20\d{2}-(?:0[1-9]|1[0-2]))`;
const OWN_PDF = new RegExp(`^/me/payslips/${MONTH}\\.pdf$`);
const STAFF_PDF = new RegExp(`^/staff/([1-9]\\d{0,8})/payslips/${MONTH}\\.pdf(\\?source=chat)?$`);

// #88 P4b: one deep link per pending request, to the To decide tab. The id is the only variable part and the label is built
// here from it, never taken from the reply.
const DECIDE_LINK = /^\/dashboard\/holiday-requests\?tab=decide(?:&request=([1-9]\d{0,8}))?$/;

const has = (user, permission) => Boolean(user?.permissions?.includes(permission));

// Returns {kind:"link", href, label}, {kind:"payslip", userId, month, source, label} or null.
export function safeAction(action, user) {
  if (!action || typeof action !== "object" || Array.isArray(action) || !user) return null;
  if (action.type === "link") {
    const decide = typeof action.href === "string" ? DECIDE_LINK.exec(action.href) : null;
    if (decide) return user.role === ROLES.MANAGER && has(user, PERMISSIONS.DECIDE_HOLIDAY_REQUESTS) ? { kind: "link", href: action.href, label: decide[1] ? `Review request #${decide[1]}` : "Open requests to decide" } : null;
    const target = typeof action.href === "string" && Object.hasOwn(LINK_TARGETS, action.href) ? LINK_TARGETS[action.href] : null;
    if (!target || !has(user, target.permission)) return null;
    return { kind: "link", href: action.href, label: target.label };
  }
  if (action.type === "download" && typeof action.path === "string" && action.path.length <= 80) {
    const own = OWN_PDF.exec(action.path);
    if (own) return has(user, PERMISSIONS.VIEW_OWN_PAYSLIPS) ? { kind: "payslip", userId: null, month: own[1], source: null } : null;
    const staff = STAFF_PDF.exec(action.path);
    if (staff && user.role === ROLES.MANAGER && has(user, PERMISSIONS.VIEW_STAFF_PAYSLIPS)) {
      return { kind: "payslip", userId: Number(staff[1]), month: staff[2], source: staff[3] ? "chat" : null };
    }
  }
  return null;
}

export function safeActions(actions, user) {
  if (!Array.isArray(actions)) return [];
  const seen = new Set();
  const result = [];
  for (const raw of actions.slice(0, 4)) {
    const action = safeAction(raw, user);
    if (!action) continue;
    const key = `${action.kind}:${action.href || ""}${action.userId ?? ""}:${action.month || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(action);
  }
  return result;
}

// Reply sources and actions that carry pay figures, so the demonstration notice is always visible with them.
export const PAY_SOURCES = Object.freeze(["my_payslips", "my_payslip_month", "my_payslip_pdf", "staff_payslips"]);
export const isPayReply = (reply) => PAY_SOURCES.includes(reply?.source) || (Array.isArray(reply?.actions) && reply.actions.some((action) => action?.type === "download"));

// Role-aware suggested prompts. Staff and Supervisor only ever see own-data prompts, each gated by its permission.
export function suggestionsFor(user) {
  const out = [];
  if (!user) return out;
  const manager = user.role === ROLES.MANAGER;
  if (manager) out.push("Check today's bookings", "Show reservation forecast", "Suggest staffing for this week", "Generate a report");
  if (has(user, PERMISSIONS.VIEW_OWN_PAYSLIPS)) out.push("Show my payslips");
  if (has(user, PERMISSIONS.VIEW_OWN_SHIFTS)) out.push("My shifts this week");
  if (has(user, PERMISSIONS.VIEW_OWN_DOCUMENTS)) out.push("Are my documents complete?");
  if (has(user, PERMISSIONS.REQUEST_HOLIDAY)) out.push("Request a holiday", "My holiday requests");
  if (manager && has(user, PERMISSIONS.VIEW_STAFF_SHIFTS)) out.push("Staff shifts this week");
  return out;
}

export const canUseAssistant = (user) => Boolean(user) && (user.role === ROLES.MANAGER || has(user, PERMISSIONS.VIEW_OWN_PAYSLIPS) || has(user, PERMISSIONS.VIEW_OWN_DOCUMENTS));
