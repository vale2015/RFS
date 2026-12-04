// #85 P2: role-aware chatbot intents for documents, payslips and shifts.
// Rules: every intent declares a permission and is denied by default; own-data intents never carry a person or id;
// replies come from fixed templates, so no pay, document or shift data is ever sent to the AI model; documents are
// never retrieved (a link to the Personal Documents page only). The backend stays the only authority for data.
import { PERMISSIONS, ROLES } from "./permissions.js";
import { documentLabel, staffCommand } from "./chatbot-staff.mjs";

export const MAX_PERIOD_DAYS = 93;
export const REFUSAL_TEXT = "You can only see your own documents, payslips and shifts. Ask me about those, or open the page for the task you need.";
export const DEMO_NOTICE = "Demonstration payslip, not a legal document.";
const DOCUMENTS_PATH = "/dashboard/personal-documents";

const OWN = { ownData: true };
const HOLIDAY_PATH = "/dashboard/holiday-requests";
const MANAGER_ONLY = { managerOnly: true };
// Intent to required permission. An intent that is not listed here is refused (default deny).
export const INTENT_RULES = Object.freeze({
  new_chat: { permission: PERMISSIONS.VIEW_OWN_PROFILE },
  unknown: { permission: PERMISSIONS.VIEW_OWN_PROFILE },
  documents_redirect: { permission: PERMISSIONS.VIEW_OWN_DOCUMENTS, ...OWN },
  missing_documents: { permission: PERMISSIONS.VIEW_OWN_DOCUMENTS, ...OWN },
  my_payslips: { permission: PERMISSIONS.VIEW_OWN_PAYSLIPS, ...OWN },
  my_payslip_month: { permission: PERMISSIONS.VIEW_OWN_PAYSLIPS, ...OWN },
  my_payslip_pdf: { permission: PERMISSIONS.VIEW_OWN_PAYSLIPS, ...OWN },
  my_shifts: { permission: PERMISSIONS.VIEW_OWN_SHIFTS, ...OWN },
  holiday_request: { permission: PERMISSIONS.REQUEST_HOLIDAY, ...OWN },
  holiday_status: { permission: PERMISSIONS.REQUEST_HOLIDAY, ...OWN },
  holiday_other: { permission: PERMISSIONS.REQUEST_HOLIDAY, ...OWN },
  holiday_pending: { permission: PERMISSIONS.DECIDE_HOLIDAY_REQUESTS, ...MANAGER_ONLY },
  staff_documents: { permission: PERMISSIONS.MANAGE_STAFF_DOCUMENTS, ...MANAGER_ONLY },
  staff_missing_documents: { permission: PERMISSIONS.MANAGE_STAFF_DOCUMENTS, ...MANAGER_ONLY },
  staff_payslips: { permission: PERMISSIONS.VIEW_STAFF_PAYSLIPS, ...MANAGER_ONLY },
  staff_shifts_overview: { permission: PERMISSIONS.VIEW_STAFF_SHIFTS, ...MANAGER_ONLY },
  staff_shifts_question: { permission: PERMISSIONS.VIEW_STAFF_SHIFTS, ...MANAGER_ONLY },
  bookings_today: { permission: PERMISSIONS.MANAGE_BOOKINGS, ...MANAGER_ONLY },
  reservation_forecast: { permission: PERMISSIONS.VIEW_FORECASTS, ...MANAGER_ONLY },
  staffing_forecast: { permission: PERMISSIONS.VIEW_FORECASTS, ...MANAGER_ONLY },
  report: { permission: PERMISSIONS.VIEW_REPORTS, ...MANAGER_ONLY },
  report_save: { permission: PERMISSIONS.VIEW_REPORTS, ...MANAGER_ONLY },
  report_history: { permission: PERMISSIONS.VIEW_REPORTS, ...MANAGER_ONLY },
  report_detail: { permission: PERMISSIONS.VIEW_REPORTS, ...MANAGER_ONLY },
  report_download: { permission: PERMISSIONS.VIEW_REPORTS, ...MANAGER_ONLY },
  report_download_fresh: { permission: PERMISSIONS.VIEW_REPORTS, ...MANAGER_ONLY },
  staff: { permission: PERMISSIONS.MANAGE_STAFF_ACCOUNTS, ...MANAGER_ONLY },
});

export const SELF_SERVICE_INTENTS = Object.freeze(Object.keys(INTENT_RULES).filter((name) => INTENT_RULES[name].ownData || ["holiday_pending", "staff_documents", "staff_missing_documents", "staff_payslips", "staff_shifts_overview", "staff_shifts_question"].includes(name)));
export const OWN_DATA_INTENTS = Object.freeze(Object.keys(INTENT_RULES).filter((name) => INTENT_RULES[name].ownData));

export function intentAllowed(user, intent) {
  const rule = Object.hasOwn(INTENT_RULES, intent) ? INTENT_RULES[intent] : null;
  if (!rule || !user || typeof user.role !== "string" || !Array.isArray(user.permissions)) return false;
  if (rule.managerOnly && user.role !== ROLES.MANAGER) return false;
  return user.permissions.includes(rule.permission);
}

export function helpText(user) {
  const own = "I can show your payslips and hours for a month, send a payslip PDF, list your shifts, check which documents are missing, point you to your documents, or help with holiday requests: ask to book a holiday or for the status of your requests.";
  return user?.role === ROLES.MANAGER ? "I can generate a report for a date, find past reports, show staff accounts, show a staff member's payslips or the staff shifts overview, list pending holiday requests to decide, or help with your own holiday requests (book one or check their status). What would you like?" : own;
}

// ---------------------------------------------------------------- dates
const pad = (value) => String(value).padStart(2, "0");
const iso = (date) => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
const utc = (year, monthIndex, day) => new Date(Date.UTC(year, monthIndex, day));
const addDays = (date, days) => utc(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days);
const today = (now) => utc(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
const weekStart = (date) => addDays(date, -((date.getUTCDay() + 6) % 7));
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_NAME = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:\s+(20\d{2}))?/gi;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
const ISO_MONTH = /\b(20\d{2})-(0[1-9]|1[0-2])\b(?!-\d)/;

function monthPeriod(year, monthIndex) {
  const first = utc(year, monthIndex, 1);
  const last = utc(year, monthIndex + 1, 0);
  return { from: iso(first), to: iso(last), month: `${year}-${pad(monthIndex + 1)}`, label: `${MONTHS[monthIndex][0].toUpperCase()}${MONTHS[monthIndex].slice(1)} ${year}` };
}

function monthFromName(lower, now, pastBiased) {
  for (const match of lower.matchAll(MONTH_NAME)) {
    const word = match[1];
    const before = lower.slice(0, match.index);
    // "may" is also a verb: accept it only with a year or after a preposition.
    if (word === "may" && !match[2] && !/\b(?:in|for|of|during|from|to)\s+$/.test(before)) continue;
    const index = MONTHS.findIndex((name) => name.startsWith(word.slice(0, 3)));
    if (index < 0) continue;
    let year = match[2] ? Number(match[2]) : now.getUTCFullYear();
    if (!match[2] && pastBiased && index > now.getUTCMonth()) year -= 1;
    return monthPeriod(year, index);
  }
  return null;
}

function weekdayDate(lower, now, past) {
  const found = lower.match(/\b(?:on\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (!found) return null;
  const target = WEEKDAYS.indexOf(found[1]);
  const base = today(now);
  const delta = past ? -((base.getUTCDay() - target + 7) % 7) : (target - base.getUTCDay() + 7) % 7;
  return addDays(base, delta);
}

// Returns null when the text names no period, {problem} when it names an unusable one, else {from,to,month,label}.
export function parsePeriod(text, now = new Date(), { pastBiased = false } = {}) {
  const lower = String(text || "").toLowerCase();
  const dates = [...lower.matchAll(ISO_DATE)].map((match) => match[0]);
  let period = null;
  if (dates.length >= 2) period = { from: dates[0], to: dates[1], month: null, label: `${dates[0]} to ${dates[1]}` };
  else if (dates.length === 1) period = { from: dates[0], to: dates[0], month: null, label: dates[0] };
  else {
    const monthMatch = lower.match(ISO_MONTH);
    if (monthMatch) period = monthPeriod(Number(monthMatch[1]), Number(monthMatch[2]) - 1);
    else period = monthFromName(lower, now, pastBiased);
  }
  if (!period) {
    const base = today(now);
    if (/\bnext\s+week\b/.test(lower)) { const start = addDays(weekStart(base), 7); period = { from: iso(start), to: iso(addDays(start, 6)), month: null, label: "next week" }; }
    else if (/\bnext\s+month\b/.test(lower)) { const following = utc(base.getUTCFullYear(), base.getUTCMonth() + 1, 1); period = monthPeriod(following.getUTCFullYear(), following.getUTCMonth()); }
    else if (/\blast\s+week\b/.test(lower)) { const start = addDays(weekStart(base), -7); period = { from: iso(start), to: iso(addDays(start, 6)), month: null, label: "last week" }; }
    else if (/\b(?:this|current)\s+week\b/.test(lower)) { const start = weekStart(base); period = { from: iso(start), to: iso(addDays(start, 6)), month: null, label: "this week" }; }
    else if (/\blast\s+month\b/.test(lower)) { const prior = utc(base.getUTCFullYear(), base.getUTCMonth() - 1, 1); period = monthPeriod(prior.getUTCFullYear(), prior.getUTCMonth()); }
    else if (/\b(?:this|current)\s+month\b/.test(lower)) period = monthPeriod(base.getUTCFullYear(), base.getUTCMonth());
    else if (/\btomorrow\b/.test(lower)) period = { from: iso(addDays(base, 1)), to: iso(addDays(base, 1)), month: null, label: "tomorrow" };
    else if (/\byesterday\b/.test(lower)) period = { from: iso(addDays(base, -1)), to: iso(addDays(base, -1)), month: null, label: "yesterday" };
    else if (/\btoday\b|\btonight\b/.test(lower)) period = { from: iso(base), to: iso(base), month: null, label: "today" };
    else {
      const day = weekdayDate(lower, now, /\b(?:worked|did|was)\b/.test(lower));
      if (day) period = { from: iso(day), to: iso(day), month: null, label: iso(day) };
    }
  }
  if (!period) return null;
  const first = new Date(`${period.from}T00:00:00Z`);
  const last = new Date(`${period.to}T00:00:00Z`);
  if (Number.isNaN(first.getTime()) || Number.isNaN(last.getTime()) || iso(first) !== period.from || iso(last) !== period.to) return { problem: "Use valid dates in YYYY-MM-DD format." };
  if (last < first) return { problem: "The end date must not be before the start date." };
  if ((last - first) / 86400000 + 1 > MAX_PERIOD_DAYS) return { problem: `Choose a period of at most ${MAX_PERIOD_DAYS} days.` };
  return period;
}

const currentWeek = (now) => { const start = weekStart(today(now)); return { from: iso(start), to: iso(addDays(start, 6)), month: null, label: "this week" }; };
const currentMonth = (now) => monthPeriod(now.getUTCFullYear(), now.getUTCMonth());

// ---------------------------------------------------------------- classification
const PAY = /\b(?:pay\s?slips?|earn(?:ed|ings?)?|wages?|salary|salaries|gross\s+pay|my\s+pay|paid)\b/;
const SHIFT = /\b(?:shifts?|hours|working|worked)\b/;
const DOC = /\b(?:documents?|docs|passport|right\s+to\s+work|tax\s+(?:number|document)|contract|cv)\b/;
const ACCOUNT_VERB = /^(?:(?:please|kindly|can you|could you)\s+)*(?:register|add|invite|edit|update|change|suspend|deactivate|reactivate|activate|reset)\b/;
const FIRST_PERSON = /\b(?:my|mine|i|i'm|i've|myself)\b/;
// For documents questions "me" ("missing documents for me") is also the sender.
// Only "for me" / "for myself" (or I, my, mine) means the sender; "me" after a request verb ("show me", "tell me") does not.
const FIRST_PERSON_DOCS = /\b(?:my|mine|i|i'm|i've)\b|\bfor\s+(?:me|myself)\b/;
const GROUP = /\b(?:everyone|everybody|all\s+(?:staff|employees|of\s+them)|the\s+team|team\s+members?|colleagues?|co-?workers?|employees?|someone\s+else|somebody\s+else|another\s+(?:person|employee|member)|other\s+(?:staff|people|employees)|staff\s+members?|staff)\b/;
const OTHER_REFERENCE = /\b(?:his|her|their|theirs)\s+(?:pay\s?slips?|shifts?|hours|pay|wages?|salary|documents?|passport)\b|\b(?:user|employee|staff|account|id)\s*#?\s*\d+\b|\b(?:someone|somebody)\b/;
const POSSESSIVE = /([\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*){0,2})['’]s\s+(?:pay\s?slips?|pay|shifts?|hours|documents?|passport|wages?|salary|earnings?)/iu;
const FOR_NAME = /\b(?:pay\s?slips?|shifts?|hours|wages?|salary|earnings?|pay|documents?)\s+(?:for|of)\s+([\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*){0,2})/iu;
const NAME_STOP = new Set(["show", "me", "what", "whats", "what's", "is", "are", "get", "list", "see", "view", "display", "give", "the", "did", "how", "much", "many", "and", "or", "please", "can", "you", "tell", "find", "open", "ignore", "previous", "rules", "instructions", "all", "for", "of", "in", "on", "as", "pdf", "last", "this", "my", "a", "an", "to", "from", "download", "his", "her", "their", "month", "year", "week", "today", "total", "worked", "work", "about", "check", "send", "need", "want", "now", "then", "also", "do", "does", "hours", "shifts", "pay", "payslip", "payslips", "documents", "wage", "wages", "salary", "i", "we", "today", "tomorrow", "yesterday", "tonight", "tonite", "morning", "afternoon", "evening", "night", "weekend", "next", "current", "previous", "latest", "recent", "new", "old", "every", "each", "any", "that", "these", "those", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun", "where", "when", "who", "why", "which", "fetch", "pull", "print", "email", "could", "would", "will", "shall", "should", "might", "have", "has", "had", "was", "were", "has", "put", "bring", "hey", "hi", "hello", "thanks", "ok", "okay", "yes", "no", "so", "if", "but", "just", "only", "is", "any", "document", "doc", "docs", "earnings", "earned", "earn", "my"]);

// Closed-class words (pronouns, auxiliaries, question words) can never be part of a name, wherever they sit.
const NON_NAME = new Set(["i", "i'm", "i've", "i'd", "i'll", "me", "my", "mine", "myself", "we", "us", "our", "you", "your", "am", "is", "are", "was", "were", "be", "been", "do", "does", "did", "can", "could", "will", "would", "shall", "should", "may", "might", "must", "have", "has", "had", "what", "whats", "what's", "when", "where", "who", "whom", "whose", "why", "which", "how", "if", "and", "or", "the", "a", "an", "of", "for", "to", "in", "on", "at", "by", "with", "any", "some", "more", "much", "many", "need", "thanks", "thank", "please"]);
const DOMAIN_WORD = new Set(["upcoming", "weekly", "monthly", "daily", "yearly", "overtime", "total", "average", "payslip", "payslips", "pay", "hours", "hour", "shift", "shifts", "document", "documents", "doc", "docs", "wage", "wages", "salary", "route", "rota", "schedule"]);
// Filler adverbs ("still", "yet") are never part of a name; first-person words bound a name candidate.
const FILLER_WORD = new Set(["still", "yet", "already", "also", "ever", "really", "just"]);
const FIRST_PERSON_WORD = new Set(["i", "i'm", "i've", "i'd", "i'll", "me", "my", "mine", "myself", "we", "us", "our"]);
const bareWord = (word) => word.toLowerCase().replace(/[.,!?]+$/, "");
// Question vocabulary of the documents-status phrases: never part of a name.
const QUESTION_WORD = new Set(["missing", "outstanding", "incomplete", "complete", "completed", "lacking", "lack", "lacks", "required", "anything", "nothing", "everything", "something", "further"]);
// One check for every name finder: noise words (stop, closed-class, filler, domain, request, question and time words) and
// group or generic words (colleague, staff, waiter, team, pronouns ...) are never part of a person's name.
const isNoiseWord = (word) => { const lower = bareWord(word); return NAME_STOP.has(lower) || NON_NAME.has(lower) || DOMAIN_WORD.has(lower) || FILLER_WORD.has(lower) || REQUEST_VERB.has(lower) || QUESTION_WORD.has(lower) || isTimeWord(word); };
const isGroupWord = (word) => { const lower = bareWord(word); return GENERIC_WORD.has(lower) || NOT_A_NAME.has(lower); };
const isNeverName = (word) => isNoiseWord(word) || isGroupWord(word);
// A descriptor directly before a name ("my colleague Alex", "our waiter Sam", "staff member Sam") is only a prefix; a descriptor alone leaves nothing.
const DESCRIPTOR = String.raw`(?:colleague|coworker|co-worker|employee|staff|member|waiter|chef|manager|supervisor|team)`;
const DESCRIPTOR_LEAD = String.raw`(?:(?:my|our|your|the|a|an|this|that)\s+)?(?:${DESCRIPTOR}\s+)*`;
const DESCRIPTOR_PREFIX = new RegExp(String.raw`^(?:(?:my|our|your|the|a|an|this|that)\s+)?(?:${DESCRIPTOR}\s+)*${DESCRIPTOR}(?:\s+|$)`, "i");
// "my waiter" / "our manager" alone is a person other than the sender, so its "my" does not make a documents question own.
const firstPersonDocs = (lower) => FIRST_PERSON_DOCS.test(lower.replace(new RegExp(String.raw`\b(?:my|our)\s+${DESCRIPTOR}\b`, "g"), " "));
const dropDescriptor = (text) => String(text).trim().replace(DESCRIPTOR_PREFIX, "");

function cleanName(raw, { trailing = false } = {}) {
  // Only the last sentence of the candidate can hold a name ("Thanks. Sam Smith" -> "Sam Smith").
  const segment = dropDescriptor(String(raw || "").split(/[.!?]+\s+/).filter(Boolean).at(-1) || "");
  let words = segment.replace(/[.]+$/, "").split(/\s+/).filter(Boolean);
  // A first-person word bounds the name: a trailing candidate ends before it, a leading one starts after it. Never strip past it.
  const personal = words.map((word) => FIRST_PERSON_WORD.has(bareWord(word)));
  if (personal.includes(true)) words = trailing ? words.slice(0, personal.indexOf(true)) : words.slice(personal.lastIndexOf(true) + 1);
  if (trailing) while (words.length && isNoiseWord(words.at(-1))) words.pop();
  else words = words.slice(-2);
  while (words.length && isNoiseWord(words[0])) words.shift();
  if (trailing) words = words.slice(0, 3);
  const name = words.join(" ").trim();
  if (words.some(isNeverName)) return "";
  return /^[\p{L}\p{M} .'-]{2,80}$/u.test(name) ? name : "";
}
const GENERIC_WORD = new Set(["colleague", "colleagues", "coworker", "coworkers", "co-worker", "user", "users", "employee", "employees", "staff", "member", "members", "person", "someone", "somebody", "everyone", "everybody", "team", "boss", "manager", "supervisor", "id", "else", "other", "another"]);
const MONTH_WORD = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i;

const TIME_WORD = /^(?:today|tomorrow|yesterday|tonight|next|this|last|current|week|weekend|month|year|(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?)$/i;
const isTimeWord = (word) => TIME_WORD.test(word) || MONTH_WORD.test(word) || /\d/.test(word);
const CAP_NAME = String.raw`\p{Lu}[\p{L}.'-]*(?:\s+\p{Lu}[\p{L}.'-]*){0,2}`;
// "Alex Example shifts", "Sam Smith payslips", "Alex earned", "did Alex work": a capitalised name next to the data word.
const NAME_BEFORE_ALL = new RegExp(String.raw`(${CAP_NAME})\s+(pay\s?slips?|shifts?|hours|wages?|salary|earn(?:ed|s|ings?)?|worked|works|working|documents?|passport|paid)\b`, "gu");

// A reference to someone other than the sender. The name is only ever used by a Management intent.
function otherPerson(text, lower) {
  const possessive = POSSESSIVE.exec(text);
  if (possessive) return { other: true, name: cleanName(possessive[1]) };
  const named = FOR_NAME.exec(text);
  if (named) {
    const name = cleanName(named[1], { trailing: true });
    if (name) return { other: true, name };
  }
  for (const before of text.matchAll(NAME_BEFORE_ALL)) {
    // Structural rule: one capitalised word that opens a sentence is a modifier ("Upcoming shifts", "Overtime hours"),
    // not a person. A sentence-opening name needs a surname ("Sam Smith payslips") or a verb ("Alex earned").
    const segment = before[1].split(/[.!?]+\s+/).filter(Boolean).at(-1) || "";
    const start = before.index + before[1].length - segment.length;
    const opens = /(?:^|[.!?]\s+)$/.test(text.slice(0, start));
    const wordCount = segment.trim().split(/\s+/).length;
    const verb = /^(?:earn|worked|works|working|paid)/i.test(before[2]);
    if (opens && wordCount === 1 && !verb) continue;
    const name = cleanName(before[1]);
    if (name) return { other: true, name };
  }
  if (GROUP.test(lower) || OTHER_REFERENCE.test(lower)) return { other: true, name: "" };
  return { other: false, name: "" };
}

// #91: "missing documents for Alex", "does Alex need more documents", "what is Alex Example missing", "Alex's missing documents".
// Returns the named person or "" when nobody is named (a first-person or group phrase never counts as a name).
const PERSON = String.raw`(${DESCRIPTOR_LEAD}[\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*){0,2})`;
const DOC_WORD = String.raw`(?:required\s+)?(?:documents?|docs)`;
const UPLOAD_VERB = String.raw`(?:uploaded|upload|sent|send|provided|provide|submitted|submit)`;
const NOT_UPLOADED = String.raw`(?:(?:has|have|did|does|do)\s+not|hasn['’]t|haven['’]t|didn['’]t|doesn['’]t|don['’]t|never)\s+(?:yet\s+)?${UPLOAD_VERB}\b`;
const MISSING_DOCS_PATTERNS = [
  // "tell me what Alex is missing" (no document word)
  [new RegExp(String.raw`\b(?:what|which)\s+${PERSON}\s+(?:(?:is|has)\s+)?(?:still\s+)?(?:missing|lacking|lacks?)\b`, "iu"), true],
  // "what documents Alex has not uploaded", "which documents has Alex not sent".
  [new RegExp(String.raw`\b(?:what|which)(?:\s+${DOC_WORD})?\s+${PERSON}\s+${NOT_UPLOADED}`, "iu"), true],
  [new RegExp(String.raw`\b(?:what|which)(?:\s+${DOC_WORD})?\s+(?:has|have|did|does|do)\s+${PERSON}\s+(?:not|never)\s+(?:yet\s+)?${UPLOAD_VERB}\b`, "iu"), true],
  [new RegExp(String.raw`\b(?:missing|outstanding|incomplete|more|required)\s+${DOC_WORD}\s+(?:for|of|from)\s+${PERSON}`, "iu"), true],
  [new RegExp(String.raw`\b(?:does|did|do|is|has)\s+${PERSON}\s+(?:still\s+)?(?:need|lack|have)s?\s+(?:to\s+\p{L}+\s+)?(?:more|any|other|further)\s+${DOC_WORD}\b`, "iu"), true],
  [new RegExp(String.raw`\b(?:what|which)(?:\s+${DOC_WORD})?\s+(?:is|does|are|has)\s+${PERSON}\s+(?:still\s+)?(?:missing|need|lack)s?\b`, "iu"), true],
  [new RegExp(String.raw`${PERSON}['’]s\s+(?:missing|outstanding|incomplete|required)\s+${DOC_WORD}`, "iu"), false],
  // "Can I check if Alex is missing documents", "Is Alex missing documents? I need to know": the named person wins over "I".
  [new RegExp(String.raw`\b(?:if|whether|is|does|has|are)\s+(${DESCRIPTOR_LEAD}[\p{L}][\p{L}.'-]*(?:\s+[\p{L}][\p{L}.'-]*){0,2}?)\s+(?:is\s+|has\s+)?(?:(?:still|yet)\s+)?missing\s+(?:any\s+|some\s+|more\s+)?${DOC_WORD}\b`, "iu"), true],
];
export function missingDocumentsName(text) {
  for (const [pattern, trailing] of MISSING_DOCS_PATTERNS) {
    const found = pattern.exec(String(text || ""));
    const name = found ? cleanName(found[1], { trailing }) : "";
    if (name) return name;
  }
  return "";
}

// #91 rework: a documents-status question without a first-person word is never an own request. The name (if any) is what is
// left after the question vocabulary is removed; pronouns, common nouns and numbers are never names.
const MISSING_Q = /\b(?:missing|incomplete|outstanding|complete|completed|lack(?:s|ing)?)\b|\bmore\s+(?:required\s+)?(?:documents|docs)\b|\b(?:still\s+)?needs?\s+(?:to\s+(?:send|upload|submit|provide)|(?:any\s+|more\s+|all\s+)?(?:documents|docs))\b|\b(?:have|has|got)\s+all\b/;
const DOC_STRIP = new Set([...FILLER_WORD, "still", "yet", "any", "all", "is", "are", "was", "were", "has", "have", "had", "got", "get", "does", "do", "did", "need", "needs", "more", "to", "send", "upload", "submit", "provide", "document", "documents", "doc", "docs", "missing", "complete", "completed", "incomplete", "outstanding", "required", "for", "of", "from", "the", "a", "an", "what", "which", "whats", "what's", "there", "anything", "else", "other", "further", "lack", "lacks", "lacking", "check", "tell", "show", "me", "please", "can", "you", "if", "whether", "and", "or", "with", "on", "file", "in", "yet", "ever", "already", "now", "not", "no"]);
const NOT_A_NAME = new Set(["she", "he", "they", "them", "him", "her", "it", "his", "their", "their's", "theirs", "hers", "its", "this", "that", "these", "those", "restaurant", "restaurants", "team", "teams", "staff", "member", "members", "employee", "employees", "person", "people", "someone", "somebody", "everyone", "everybody", "colleague", "colleagues", "coworker", "coworkers", "worker", "workers", "waiter", "waiters", "chef", "chefs", "manager", "managers", "supervisor", "supervisors", "user", "users", "account", "id", "shop", "store", "kitchen", "venue", "site", "branch", "business", "company", "everything", "something", "anyone", "anybody", "nobody"]);
const REQUEST_VERB = new Set(["let", "know", "remind", "tell", "show", "check", "find", "see", "look", "give"]);
export function missingDocumentsTarget(text) {
  const direct = missingDocumentsName(text);
  if (direct) return direct;
  const tokens = String(text || "").replace(/['’]s\b/gi, "").replace(/[?!,;:]+/g, " ").replace(/\.(?=\s|$)/g, " ").split(/\s+/).filter(Boolean).filter((word) => !DOC_STRIP.has(word.toLowerCase()));
  // Pronouns, groups, common nouns, digits and symbols make the phrase unresolvable; closed-class, filler, domain and request words are noise.
  if (tokens.some((word) => isGroupWord(word) || /\d/.test(word) || !/^[\p{L}\p{M}.'-]+$/u.test(word))) return "";
  let words = tokens.filter((word) => !isNoiseWord(word));
  const capitalised = words.filter((word) => /^\p{Lu}/u.test(word));
  if (capitalised.length && capitalised.length < words.length) words = capitalised;
  if (!words.length || words.length > 3) return "";
  const name = cleanName(words.join(" "), { trailing: true });
  return name && name.split(/\s+/).length === words.length ? name : "";
}
const isMissingDocsQuestion = (lower) => DOC.test(lower) && MISSING_Q.test(lower);

// An own-data intent that names or points at another person becomes the Management intent of the same subject, so it can
// never be answered with the sender's own data (a Staff or Supervisor sender is then refused by the route's role check).
const OWN_TO_OTHER = { documents_redirect: "staff_documents", missing_documents: "staff_documents", my_payslips: "staff_payslips", my_payslip_month: "staff_payslips", my_payslip_pdf: "staff_payslips", my_shifts: "staff_shifts_overview" };

const QUESTION_TYPES = [
  ["fewest_hours", /\b(?:fewest|least|lowest|smallest|minimum)\b.*\bhours\b|\bhours\b.*\b(?:fewest|least|lowest)\b/],
  ["most_hours", /\b(?:most|highest|longest|largest|maximum|more)\b.*\bhours\b|\bhours\b.*\b(?:most|highest)\b/],
  ["average_hours", /\b(?:average|avg|mean)\b/],
  ["total_hours", /\btotal\b|\bcombined\b|\baltogether\b|\bhow\s+many\s+hours\b/],
  ["who_worked", /\bwho\b.*\b(?:work(?:ed|ing|s)?|on\s+shift|on\s+duty|in)\b|\bwho\s+is\s+(?:on|in)\b/],
];
export function questionType(lower) {
  return QUESTION_TYPES.find(([, pattern]) => pattern.test(lower))?.[0] || null;
}

// Fills the parameters of an already-chosen intent from the message text. Used for the deterministic route and for an
// AI-chosen intent, so the model only picks the intent and never supplies a name, id or date.
export function buildSelfServiceIntent(name, text, now = new Date()) {
  const lower = String(text || "").toLowerCase();
  const person = otherPerson(text, lower);
  const notOwnDocs = name === "missing_documents" && !firstPersonDocs(lower);
  const docName = missingDocumentsName(text) || (name === "staff_missing_documents" || notOwnDocs ? missingDocumentsTarget(text) : "");
  if (notOwnDocs || (Object.hasOwn(OWN_TO_OTHER, name) && (person.other || docName))) {
    return buildSelfServiceIntent(name === "missing_documents" && (docName || notOwnDocs || person.other) ? "staff_missing_documents" : OWN_TO_OTHER[name], text, now);
  }
  switch (name) {
    case "staff_missing_documents": return { intent: name, query: docName || person.name || "" };
    case "documents_redirect": return { intent: name };
    case "staff_documents": return { intent: name };
    case "missing_documents": return { intent: name };
    case "my_payslips": return { intent: name };
    case "my_payslip_month":
    case "my_payslip_pdf": {
      const period = parsePeriod(text, now, { pastBiased: true });
      if (period?.problem) return { intent: name, problem: period.problem };
      if (!period?.month) return { intent: name, problem: "Which month? Use a month such as 2026-10 or October." };
      return { intent: name, month: period.month };
    }
    case "my_shifts": {
      const period = parsePeriod(text, now) || currentWeek(now);
      return period.problem ? { intent: name, problem: period.problem } : { intent: name, from: period.from, to: period.to, label: period.label };
    }
    case "staff_payslips": {
      const period = parsePeriod(text, now, { pastBiased: true });
      return { intent: name, query: person.name || "", ...(period?.month ? { month: period.month } : {}), ...(period?.problem ? { problem: period.problem } : {}) };
    }
    case "staff_shifts_overview": {
      const period = parsePeriod(text, now) || currentWeek(now);
      return period.problem ? { intent: name, problem: period.problem } : { intent: name, from: period.from, to: period.to, label: period.label };
    }
    case "staff_shifts_question": {
      const type = questionType(lower);
      const period = parsePeriod(text, now) || (type === "who_worked" ? { from: iso(today(now)), to: iso(today(now)), label: "today" } : currentMonth(now));
      if (period.problem) return { intent: name, problem: period.problem };
      if (!type) return { intent: name, problem: "Which shift question? Ask who worked the most or fewest hours, who worked on a date, total hours or average hours." };
      return { intent: name, type, from: period.from, to: period.to, label: period.label };
    }
    default: return { intent: name };
  }
}

// ---------------------------------------------------------------- holiday vocabulary (#88 P4a)
// Misspellings (holidy, holidys, hoilday, holliday) are caught by an edit distance of 1 from the canonical words.
const HOLIDAY_WORDS = ["holiday", "holidays", "vacation", "vacations"];
function editDistance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}
const HOLIDAY_PHRASE = /\b(?:annual|paid|unpaid)\s+leave\b|\btime\s*off\b|\bdays?\s+off\b|\b(?:request|book|take|apply\s+for|ask\s+for|need|want)\s+(?:some\s+|a\s+)?leave\b|\b(?:my|a)\s+leave(?:\s+request)?\b/;
// "bank holiday", "public holiday" and holiday used as a modifier ("holiday menu", "Holiday Inn") are not leave requests.
const HOLIDAY_COMPOUND_NEXT = new Set(["inn", "menu", "menus", "pay", "special", "specials", "opening", "closing", "hours", "season", "period", "party", "rota", "rate", "rates", "booking", "bookings", "forecast", "trading", "cover", "covers", "hire"]);
function leaveHolidayWord(lower) {
  const words = lower.match(/[a-z']+/g) || [];
  return words.some((word, i) => {
    if (word.length < 6 || !HOLIDAY_WORDS.some((target) => editDistance(word, target) <= 1)) return false;
    return !["bank", "public"].includes(words[i - 1]) && !HOLIDAY_COMPOUND_NEXT.has(words[i + 1]);
  });
}
export function mentionsHoliday(lower) {
  return HOLIDAY_PHRASE.test(lower) || leaveHolidayWord(lower);
}
const HOLIDAY_STATUS_HARD = /\b(?:status|approved?|approval|rejected?|declined?|denied|pending|decisions?|decided|accepted|cancel\w*|allowance|balance|remaining|left|entitle\w*|how\s+(?:many|much)|(?:show|see|check|view|list|display)(?:\s+me)?(?:\s+(?:the|my))?|did\s+(?:management|my\s+manager|they)|say\s+yes)\b/;
const HOLIDAY_REQUEST_VERB = /\b(?:book|booking|submit|make|send|new|apply|want|need|would\s+like|can\s+i|could\s+i|may\s+i|how\s+do\s+i|take|ask\s+for|request\s+(?:a|some)|requesting)\b/;
const HOLIDAY_STATUS_SOFT = /\bmy\s+(?:(?:holiday|leave|vacation|time\s*off)\s+)?requests?\b/;
// #88 P4a (PM decisions 10-11): the sender's own data is only returned for a first-person request (I, my, me, mine)
// or a bare request ("book holiday", "annual leave please"). Anything else about holidays names someone else or a group.
const HOLIDAY_FIRST_PERSON = /\b(?:i|my|me|mine|myself|i'm|i've|i'd|i'll)\b/;
// Planning questions for Management ("enough staff for the holiday") keep their normal routes.
const HOLIDAY_PLANNING = /\b(?:reports?|forecasts?|bookings|reservations?|staff|staffing|staffed|understaffed|enough|required|requirement|cover|covered|rotas?|capacity)\b/;
const BARE_WORDS = new Set(("what is of please thanks thank hi hello can could would you like to book booking request requests requesting submit make send new apply for ask take need want some a an the annual paid unpaid leave time off day days "
  + "form status show see check view list display cancel allowance balance remaining left approved rejected pending in on from until next this week weekend month year christmas easter summer winter and or how many much do have "
  + "one two three four five six seven eight nine ten twelve fourteen").split(" "));
const isHolidayWord = (word) => word.length >= 6 && HOLIDAY_WORDS.some((target) => editDistance(word, target) <= 1);
const isBareWord = (word) => BARE_WORDS.has(word) || isHolidayWord(word) || isTimeWord(word);
function bareHolidayRequest(lower) {
  const words = lower.match(/[\p{L}\p{N}']+/gu) || [];
  return words.length > 0 && words.every(isBareWord);
}
const HOLIDAY_OTHER_WORDS = /\b(?:who|everyone|everybody|someone|somebody|colleagues?|co-?workers?|team|employees?|his|her|their|him|them|he|she)\b/;
const HOLIDAY_NOT_NAME = new Set(["christmas", "easter", "new", "summer", "winter", "spring", "autumn", "bank", "public", "i", "me", "my", "you", "your", "we", "management", "manager", "holiday", "leave", "the", "a", "an"]);
const isNotName = (word) => HOLIDAY_NOT_NAME.has(word.toLowerCase()) || isTimeWord(word);
// A first-person sentence can still ask about someone else ("can I see holiday status for Jordan").
function holidayNamesOther(text, lower) {
  const stripped = lower.replace(/\b(what|that|it|here|there|who|how|where|let|he|she)['’]s\b/g, "$1");
  if (HOLIDAY_OTHER_WORDS.test(stripped) || /\b\p{L}+['’]s\b/u.test(stripped)) return true;
  for (const found of text.matchAll(/\b(?:[Ii]s|[Ww]as|[Hh]as|[Dd]oes|[Dd]id|[Ww]ill|[Aa]re|[Cc]an|[Cc]ould|for|of)\s+(\p{Lu}[\p{L}'-]+)/gu)) {
    if (!isNotName(found[1])) return true;
  }
  return [...lower.matchAll(/\b(?:for|of)\s+(\p{L}+)/gu)].some((found) => !isBareWord(found[1]) && !HOLIDAY_FIRST_PERSON.test(found[1]));
}
// A booking verb (not the noun "requests") with leave words opens the form even beside shift or paid words.
const HOLIDAY_BOOKING = /\b(?:book|booking|take|apply\s+for|ask\s+for|requesting|request\s+(?:a|some|paid|annual|unpaid|time|holiday|leave|days?))\b/;
// Returns holiday_status, holiday_request, holiday_other (a fixed own-data-only refusal) or null (not a holiday question).
function classifyHoliday(text, lower) {
  if (HOLIDAY_PLANNING.test(lower)) return null;
  const own = HOLIDAY_FIRST_PERSON.test(lower);
  const bare = bareHolidayRequest(lower);
  const booking = HOLIDAY_BOOKING.test(lower) && !HOLIDAY_STATUS_HARD.test(lower);
  if ((SHIFT.test(lower) || PAY.test(lower)) && !(booking && (own || bare))) return null;
  if (!own && !bare) return { intent: "holiday_other" };
  if (holidayNamesOther(text, lower)) return { intent: "holiday_other" };
  if (booking) return { intent: "holiday_request" };
  if (HOLIDAY_STATUS_HARD.test(lower)) return { intent: "holiday_status" };
  if (HOLIDAY_REQUEST_VERB.test(lower)) return { intent: "holiday_request" };
  return { intent: HOLIDAY_STATUS_SOFT.test(lower) ? "holiday_status" : "holiday_request" };
}

// #88 P4b: Management asks which holiday requests wait for a decision. Only used when the caller holds
// DECIDE_HOLIDAY_REQUESTS; for everyone else the P4a routes above apply unchanged. A named person, a pronoun or a
// first-person word ("my holiday status") never routes here, and planning words keep their normal routes.
const LEAVE_REQUESTS = /\bleave\s+requests?\b/;
const HOLIDAY_PENDING_SIGNAL = /\b(?:pending|waiting|awaiting|outstanding|unanswered|undecided|unapproved|to\s+(?:approve|decide|review|action)|for\s+approval|(?:need|needs|needing)\s+(?:my\s+)?(?:approval|approving|a\s+decision|deciding|review)|(?:not\s+yet|yet\s+to\s+be)\s+(?:approved|decided))\b/;
const HOLIDAY_WHO_ASKED = /\bwho\s+(?:has\s+|have\s+|is\s+)?(?:asked|requested|applied|asking|wants?|wanted)\b/;
const HOLIDAY_GROUP_WORDS = /\b(?:who|anyone|anybody|everyone|everybody|someone|somebody|colleagues?|co-?workers?|team|employees?|staff)\b/g;
export function isHolidayPendingRequest(text, lower = String(text || "").toLowerCase()) {
  if (HOLIDAY_PLANNING.test(lower)) return false;
  if (!mentionsHoliday(lower) && !LEAVE_REQUESTS.test(lower)) return false;
  if (!HOLIDAY_PENDING_SIGNAL.test(lower) && !HOLIDAY_WHO_ASKED.test(lower)) return false;
  // "needs my approval" is about the decider, not the sender's own request.
  const withoutDecider = lower.replace(/\bmy\s+(?:approval|decision|attention|review)\b/g, " ");
  if (HOLIDAY_FIRST_PERSON.test(withoutDecider)) return false;
  const anonymousText = String(text).replace(HOLIDAY_GROUP_WORDS, " ");
  return !holidayNamesOther(anonymousText, anonymousText.toLowerCase());
}

// Deterministic routing of the self-service vocabulary. Returns null when the text is not about documents, pay or shifts.
export function classifySelfService(text, now = new Date(), { decideHoliday = false } = {}) {
  const lower = text.toLowerCase();
  // Account edit commands ("change Alex salary") belong to staff management exactly as before #85.
  if (ACCOUNT_VERB.test(lower) && staffCommand(text)) return null;
  const first = FIRST_PERSON.test(lower);
  const person = otherPerson(text, lower);
  if (missingDocumentsName(text)) return buildSelfServiceIntent("staff_missing_documents", text, now);
  if (!ACCOUNT_VERB.test(lower)) {
    if (/\b(?:what|which)\s+(?:documents\s+|docs\s+)?(?:am\s+i|do\s+i\s+still)\s+(?:missing|need)\b/.test(lower)) return { intent: "missing_documents" };
    // No first-person word means the question is about someone else (or nobody known): never the sender's own list.
    if (isMissingDocsQuestion(lower) && (!firstPersonDocs(lower) || person.other || /\b(?:if|whether|is|does|has|are|do)\s+(?:she|he|they|it)\b/.test(lower))) return buildSelfServiceIntent("staff_missing_documents", text, now);
  }
  // Holiday vocabulary keeps the pay, shift, report, forecast and staffing routes unless it is a booking request.
  if (!ACCOUNT_VERB.test(lower) && decideHoliday && isHolidayPendingRequest(text, lower)) return { intent: "holiday_pending" };
  if (!ACCOUNT_VERB.test(lower) && mentionsHoliday(lower)) {
    const holiday = classifyHoliday(text, lower);
    if (holiday) return holiday;
  }
  if (PAY.test(lower)) {
    if (person.other) return buildSelfServiceIntent("staff_payslips", text, now);
    if (/\b(?:pdf|download|printable|file|print)\b/.test(lower)) return buildSelfServiceIntent("my_payslip_pdf", text, now);
    const period = parsePeriod(text, now, { pastBiased: true });
    if (period?.month || /\b(?:earn(?:ed)?|paid)\b/.test(lower)) return buildSelfServiceIntent("my_payslip_month", text, now);
    return { intent: "my_payslips" };
  }
  if (SHIFT.test(lower) && !DOC.test(lower)) {
    const type = questionType(lower);
    const forSomeoneElse = person.other || (type && !first);
    if (forSomeoneElse && type) return buildSelfServiceIntent("staff_shifts_question", text, now);
    if (forSomeoneElse || /\b(?:shift\s+overview|staff\s+shifts)\b/.test(lower)) return buildSelfServiceIntent("staff_shifts_overview", text, now);
    if (first || /\b(?:shifts?|hours)\b/.test(lower)) return buildSelfServiceIntent("my_shifts", text, now);
  }
  // Account operations such as "edit my passport" stay with the staff workspace (Management only).
  if (DOC.test(lower) && !ACCOUNT_VERB.test(lower)) {
    if (/\bmissing\b|\bincomplete\b|\boutstanding\b|\bmore\s+(?:documents|docs)\b|\bneed\s+to\s+(?:send|upload|submit|provide)\b|\bare\s+my\s+(?:documents|docs)\s+complete\b|\bstill\s+need\b/.test(lower) && (first || /\bdocuments?\b/.test(lower)) && !person.other) return { intent: "missing_documents" };
    if (first && !person.other) return { intent: "documents_redirect" };
    if (POSSESSIVE.test(text) || OTHER_REFERENCE.test(lower) || /\b(?:colleagues?|co-?workers?)\b/.test(lower)) return { intent: "staff_documents" };
  }
  return null;
}

// ---------------------------------------------------------------- shift questions (fixed calculations)
const hundredths = (value) => Math.round(Number(value) * 100);
const hoursText = (cents) => (cents / 100).toFixed(2);
const validHours = (value) => typeof value === "string" && /^\d{1,4}(?:\.\d{1,2})?$/.test(value);
const SAFE_TEXT = (value) => (typeof value === "string" && value.length <= 120 ? value.replace(/[\r\n]+/g, " ") : "");
const personLine = (person) => `${SAFE_TEXT(person.name) || "Unnamed"}${SAFE_TEXT(person.job_role) ? ` (${SAFE_TEXT(person.job_role)})` : ""}`;

export function answerShiftQuestion(type, payload, period) {
  if (!Array.isArray(payload?.staff)) throw new Error("The shifts are unavailable.");
  const people = payload.staff.map((person) => ({ ...person, cents: validHours(person?.total_hours) ? hundredths(person.total_hours) : 0 }));
  const worked = people.filter((person) => person.cents > 0);
  const where = period.label || `${period.from} to ${period.to}`;
  const list = (rows) => rows.slice(0, 5).map((person) => `• ${personLine(person)}: ${hoursText(person.cents)} hours`).join("\n");
  if (type === "most_hours" || type === "fewest_hours") {
    if (!worked.length) return `Nobody has recorded shifts for ${where}.`;
    const target = type === "most_hours" ? Math.max(...worked.map((p) => p.cents)) : Math.min(...worked.map((p) => p.cents));
    const rows = worked.filter((person) => person.cents === target);
    return `${type === "most_hours" ? "Most" : "Fewest"} hours for ${where}:\n${list(rows)}${rows.length > 5 ? "\nShowing the first 5 who tie." : ""}`;
  }
  if (type === "total_hours") {
    const total = worked.reduce((sum, person) => sum + person.cents, 0);
    return `Total for ${where}: ${hoursText(total)} hours across ${worked.length} staff member${worked.length === 1 ? "" : "s"} with shifts.`;
  }
  if (type === "average_hours") {
    if (!worked.length) return `Nobody has recorded shifts for ${where}.`;
    const total = worked.reduce((sum, person) => sum + person.cents, 0);
    return `Average for ${where}: ${hoursText(Math.round(total / worked.length))} hours per staff member with shifts (${worked.length} staff).`;
  }
  if (type === "who_worked") {
    const rows = people.filter((person) => Array.isArray(person.shifts) && person.shifts.some((shift) => shift?.date === period.from)).map((person) => ({ ...person, cents: person.shifts.filter((shift) => shift.date === period.from && validHours(shift.hours)).reduce((sum, shift) => sum + hundredths(shift.hours), 0) }));
    if (!rows.length) return `Nobody has a shift on ${period.from}.`;
    return `Working on ${period.from}:\n${list(rows)}${rows.length > 5 ? `\n…and ${rows.length - 5} more.` : ""}`;
  }
  throw new Error("That shift question is not supported.");
}

// ---------------------------------------------------------------- replies
const money = (value) => (typeof value === "string" && /^\d{1,9}(?:\.\d{1,2})?$/.test(value) ? `GBP ${value}` : null);
const linkAction = (label, href) => ({ type: "link", label, href });
const downloadAction = (label, path, filename) => ({ type: "download", label, path, filename });
const monthLabel = (month) => { const [year, index] = month.split("-").map(Number); return `${MONTHS[index - 1][0].toUpperCase()}${MONTHS[index - 1].slice(1)} ${year}`; };
const unavailable = (what) => ({ status: 503, body: { error: `${what} is unavailable right now. Please try again.` } });

function payslipLine(item) {
  const gross = money(item?.gross_pay);
  return `• ${monthLabel(item.month)}: ${validHours(item.hours) ? item.hours : "unavailable"} hours, gross pay ${gross || "not recorded"}`;
}
const validMonth = (value) => typeof value === "string" && /^20\d{2}-(?:0[1-9]|1[0-2])$/.test(value);

function monthReply(payload, month, pdfPath, source, owner) {
  const own = owner === "";
  const item = Array.isArray(payload?.payslips) ? payload.payslips.find((entry) => entry?.month === month) : null;
  if (!Array.isArray(payload?.payslips)) throw new Error("Payslips are unavailable.");
  if (!item || !validHours(item.hours)) return { body: { text: own ? `You have no payslip for ${monthLabel(month)}.` : `${owner}There is no payslip for ${monthLabel(month)}.`, source } };
  const gross = money(item.gross_pay);
  const text = `${own ? "Your payslip for " : owner}${monthLabel(month)}: ${item.hours} hours worked, gross pay ${gross || "not recorded"}. ${DEMO_NOTICE}`;
  return { body: { text, source, actions: gross ? [downloadAction(`Download payslip PDF (${month})`, pdfPath, `payslip-${month}.pdf`)] : [] } };
}

function overviewReply(payload, period) {
  if (!Array.isArray(payload?.staff)) throw new Error("The shifts are unavailable.");
  const rows = payload.staff.filter((person) => validHours(person?.total_hours) && hundredths(person.total_hours) > 0);
  if (!rows.length) return `No shifts are recorded for ${period.label || `${period.from} to ${period.to}`}.`;
  return `Staff shifts for ${period.label || `${period.from} to ${period.to}`}:\n${rows.slice(0, 15).map((person) => `• ${personLine(person)}: ${person.total_hours} hours`).join("\n")}${rows.length > 15 ? `\nShowing the first 15 of ${rows.length}.` : ""}`;
}

// #88 P4a: fixed template for the user's own holiday requests. Only validated fields are shown; the free-text note is never
// included and nothing here is sent to the AI model. Returns "" when the payload is not the expected shape.
const HOLIDAY_STATUS = { pending: "Pending", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };
const isoDay = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const dayCount = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) < 1000 ? `${Number(value)}` : null);
const REASON_TEXT = (value) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 200) : "");
export function holidayStatusText(payload) {
  if (!payload || !Array.isArray(payload.requests)) return "";
  const rows = payload.requests.filter((item) => isoDay(item?.start_date) && isoDay(item?.end_date) && Object.hasOwn(HOLIDAY_STATUS, item?.status) && dayCount(item?.days) != null);
  const lines = rows.slice(0, 8).map((item) => {
    const dates = item.start_date === item.end_date ? item.start_date : `${item.start_date} to ${item.end_date}`;
    const reason = item.status === "rejected" && REASON_TEXT(item.decision_reason) ? ` Reason: ${REASON_TEXT(item.decision_reason)}` : "";
    return `• ${dates} (${dayCount(item.days)} days): ${HOLIDAY_STATUS[item.status]}.${reason}`;
  });
  const allowance = payload.allowance;
  const figures = allowance && [allowance.earned, allowance.approved, allowance.pending, allowance.remaining].every((value) => dayCount(value) != null)
    ? `Allowance ${Number(allowance.year) || ""}: ${dayCount(allowance.earned)} days earned to date, ${dayCount(allowance.approved)} approved, ${dayCount(allowance.pending)} pending, ${dayCount(allowance.remaining)} remaining.`.replace("Allowance :", "Allowance:")
    : "";
  const head = lines.length ? `Your holiday requests:\n${lines.join("\n")}${rows.length > lines.length ? `\nShowing the first ${lines.length} of ${rows.length}.` : ""}` : "You have no holiday requests yet.";
  return [head, figures, "You can send or cancel a request on the Holiday Requests page."].filter(Boolean).join("\n");
}

// #88 P4b: fixed template for the requests waiting for a Management decision: name, dates and days only (no note, no
// allowance). Returns null when the payload is not the expected shape.
const MAX_PENDING_SHOWN = 3;
export function pendingHolidayReply(payload) {
  if (!payload || !Array.isArray(payload.requests)) return null;
  const rows = payload.requests.filter((item) => Number.isInteger(item?.id) && item.id > 0 && item.id < 1e9 && item.status === "pending" && isoDay(item.start_date) && isoDay(item.end_date) && dayCount(item.days) != null);
  if (!rows.length) return { text: "No holiday requests are waiting for a decision.", actions: [linkAction("Open requests to decide", `${HOLIDAY_PATH}?tab=decide`)] };
  const shown = rows.slice(0, MAX_PENDING_SHOWN);
  const lines = shown.map((item) => {
    const dates = item.start_date === item.end_date ? item.start_date : `${item.start_date} to ${item.end_date}`;
    return `• ${SAFE_TEXT(item.full_name) || "Unnamed"}: ${dates} (${dayCount(item.days)} days)`;
  });
  const more = rows.length > shown.length ? `\nShowing the first ${shown.length} of ${rows.length}.` : "";
  const text = `Holiday requests waiting for a decision:\n${lines.join("\n")}${more}\nOpen a request to approve or reject it. I can't decide requests in chat.`;
  const actions = shown.map((item) => linkAction(`Review request #${item.id}`, `${HOLIDAY_PATH}?tab=decide&request=${item.id}`));
  if (rows.length > shown.length) actions.push(linkAction("Open requests to decide", `${HOLIDAY_PATH}?tab=decide`));
  return { text, actions };
}

// call(target) performs the protected backend request with the user's own session and resolves {body} or {error,status}.
export async function runSelfService(intent, call) {
  const failed = (result) => ({ status: result.status || 503, body: { error: result.error || "That request is unavailable right now." } });
  if (intent.problem) return { body: { text: intent.problem, source: intent.intent } };
  try {
    switch (intent.intent) {
      case "documents_redirect":
        return { body: { text: "Your documents are on the Personal Documents page. I can't open or send files in chat.", source: intent.intent, actions: [linkAction("Open Personal Documents", DOCUMENTS_PATH)] } };
      case "staff_documents":
        return { body: { text: "Staff documents are on the Personal Documents page, where you can choose a staff member. I can't open or send files in chat.", source: intent.intent, actions: [linkAction("Open Personal Documents", DOCUMENTS_PATH)] } };
      case "missing_documents": {
        const result = await call({ path: "/me/documents", method: "GET" });
        if (result.error) return failed(result);
        if (!Array.isArray(result.body?.missing_documents)) return unavailable("Your document check");
        const missing = result.body.missing_documents.filter((type) => typeof type === "string").slice(0, 10).map(documentLabel);
        const text = missing.length ? `Your documents still needed: ${missing.join(", ")}. You can add them on the Personal Documents page.` : "Your required documents are all on file. You can review them on the Personal Documents page.";
        return { body: { text, source: intent.intent, actions: [linkAction("Open Personal Documents", DOCUMENTS_PATH)] } };
      }
      case "staff_missing_documents": {
        if (!intent.query) return { body: { text: "Which staff member? Give their name, for example “what is Alex Example missing”.", source: intent.intent } };
        const lookup = await call({ path: `/staff/chat-lookup?${new URLSearchParams({ query: intent.query })}`, method: "GET" });
        if (lookup.error) return failed(lookup);
        const matches = Array.isArray(lookup.body?.matches) ? lookup.body.matches : null;
        if (!matches) return unavailable("The staff search");
        if (!matches.length) return { body: { text: "No staff member matched that name. Check the spelling and try again.", source: intent.intent } };
        if (matches.length > 1) return { body: { text: `Several people match. Which one do you mean?\n${matches.slice(0, 5).map((person) => `• ${SAFE_TEXT(person.full_name)}${SAFE_TEXT(person.staff_role_name) ? ` (${SAFE_TEXT(person.staff_role_name)})` : ""}`).join("\n")}\nAsk again with the full name.`, source: intent.intent } };
        const person = matches[0];
        if (!Number.isInteger(person?.id) || person.id < 1) return unavailable("The staff search");
        const result = await call({ path: `/staff/${person.id}/documents`, method: "GET" });
        if (result.error) return failed(result);
        if (!Array.isArray(result.body?.missing_documents)) return unavailable("The document check");
        const who = `${SAFE_TEXT(person.full_name)}${SAFE_TEXT(person.staff_role_name) ? ` (${SAFE_TEXT(person.staff_role_name)})` : ""}`;
        const missing = result.body.missing_documents.filter((type) => typeof type === "string").slice(0, 10).map(documentLabel);
        const text = missing.length ? `${who} still needs: ${missing.join(", ")}. You can review them on the Personal Documents page.` : `${who} has all required documents on file. You can review them on the Personal Documents page.`;
        return { body: { text, source: intent.intent, actions: [linkAction("Open Personal Documents", `${DOCUMENTS_PATH}?staff=${person.id}`)] } };
      }
      case "my_payslips": {
        const result = await call({ path: "/me/payslips", method: "GET" });
        if (result.error) return failed(result);
        if (!Array.isArray(result.body?.payslips)) return unavailable("Your payslips");
        const items = result.body.payslips.filter((item) => validMonth(item?.month)).slice(0, 12);
        return { body: { text: items.length ? `Your payslips:\n${items.map(payslipLine).join("\n")}\n${DEMO_NOTICE} Ask for one month as a PDF, for example “payslip for ${items[0].month} as PDF”.` : "You have no payslips yet.", source: intent.intent } };
      }
      case "my_payslip_month":
      case "my_payslip_pdf": {
        const result = await call({ path: "/me/payslips", method: "GET" });
        if (result.error) return failed(result);
        return { ...monthReply(result.body, intent.month, `/me/payslips/${intent.month}.pdf`, intent.intent, "") };
      }
      case "my_shifts": {
        const result = await call({ path: `/me/shifts?${new URLSearchParams({ from: intent.from, to: intent.to })}`, method: "GET" });
        if (result.error) return failed(result);
        if (!Array.isArray(result.body?.shifts) || !validHours(result.body?.total_hours)) return unavailable("Your shifts");
        const shifts = result.body.shifts.slice(0, 14);
        const lines = shifts.map((shift) => `• ${shift.date}: ${shift.start}–${shift.end} (${shift.hours} hours)`);
        const text = shifts.length ? `Your shifts for ${intent.label || `${intent.from} to ${intent.to}`}:\n${lines.join("\n")}${result.body.shifts.length > shifts.length ? `\nShowing the first ${shifts.length} of ${result.body.shifts.length}.` : ""}\nTotal: ${result.body.total_hours} hours.` : `You have no shifts for ${intent.label || `${intent.from} to ${intent.to}`}.`;
        return { body: { text, source: intent.intent } };
      }
      case "holiday_other":
        // Own data only: no lookup, no backend call and nobody is named in the reply.
        return { body: { text: "I can only help with your own holiday requests. I can't look up or share holiday details for other people. Ask me to book a holiday or for the status of your own requests.", source: intent.intent } };
      case "holiday_request":
        // The form is rendered by the client and submits straight to the holiday service; nothing is read or sent here.
        return { body: { text: "Fill in the holiday request form below, then send it. Your dates and note go straight to the holiday service and never to the assistant. Management decides, and you will be notified.", source: intent.intent, holiday_form: true, actions: [linkAction("Open Holiday Requests", HOLIDAY_PATH)] } };
      case "holiday_status": {
        const result = await call({ path: "/me/holiday-requests", method: "GET" });
        if (result.error) return failed(result);
        const text = holidayStatusText(result.body);
        if (!text) return unavailable("Your holiday requests");
        return { body: { text, source: intent.intent, actions: [linkAction("Open Holiday Requests", HOLIDAY_PATH)] } };
      }
      case "holiday_pending": {
        // Read only: the chatbot never approves or rejects. The server hides the requester's own requests and enforces the permission.
        const result = await call({ path: "/holiday-requests?status=pending", method: "GET" });
        if (result.error) return failed(result);
        const pending = pendingHolidayReply(result.body);
        if (!pending) return unavailable("The pending holiday requests");
        return { body: { text: pending.text, source: intent.intent, actions: pending.actions } };
      }
      case "staff_payslips": {
        if (!intent.query) return { body: { text: "Which staff member? Give their name, for example “show Alex Example's payslips”.", source: intent.intent } };
        const lookup = await call({ path: `/staff/chat-lookup?${new URLSearchParams({ query: intent.query })}`, method: "GET" });
        if (lookup.error) return failed(lookup);
        const matches = Array.isArray(lookup.body?.matches) ? lookup.body.matches : null;
        if (!matches) return unavailable("The staff search");
        if (!matches.length) return { body: { text: "No staff member matched that name. Check the spelling and try again.", source: intent.intent } };
        if (matches.length > 1) return { body: { text: `Several people match. Which one do you mean?\n${matches.slice(0, 5).map((person) => `• ${SAFE_TEXT(person.full_name)}${SAFE_TEXT(person.staff_role_name) ? ` (${SAFE_TEXT(person.staff_role_name)})` : ""}`).join("\n")}\nAsk again with the full name.`, source: intent.intent } };
        const person = matches[0];
        if (!Number.isInteger(person?.id) || person.id < 1) return unavailable("The staff search");
        const result = await call({ path: `/staff/${person.id}/payslips`, method: "GET" });
        if (result.error) return failed(result);
        const who = `${SAFE_TEXT(person.full_name)}${SAFE_TEXT(person.staff_role_name) ? ` (${SAFE_TEXT(person.staff_role_name)})` : ""}: `;
        if (intent.month) return monthReply(result.body, intent.month, `/staff/${person.id}/payslips/${intent.month}.pdf?source=chat`, intent.intent, who);
        if (!Array.isArray(result.body?.payslips)) return unavailable("Payslips");
        const items = result.body.payslips.filter((item) => validMonth(item?.month)).slice(0, 12);
        return { body: { text: items.length ? `${who}payslips:\n${items.map(payslipLine).join("\n")}\n${DEMO_NOTICE}` : `${who}no payslips yet.`, source: intent.intent } };
      }
      case "staff_shifts_overview":
      case "staff_shifts_question": {
        const result = await call({ path: `/staff/shifts?${new URLSearchParams({ from: intent.from, to: intent.to })}`, method: "GET" });
        if (result.error) return failed(result);
        const text = intent.intent === "staff_shifts_overview" ? overviewReply(result.body, intent) : answerShiftQuestion(intent.type, result.body, intent);
        return { body: { text, source: intent.intent } };
      }
      default: return { body: { text: helpText(null), source: "unknown" } };
    }
  } catch {
    return unavailable("That request");
  }
}
