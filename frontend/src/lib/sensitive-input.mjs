// #81 P5: sensitive-input guard for free chat text (plan section 2.7).
// Personal values belong in the structured staff fields. A message that looks like a passport number or
// National Insurance number (always), or a date of birth or postcode (while a staff conversation is active, or when the message names a personal detail),
// is never forwarded to the model, the staff search or the transcript. Pattern matching is imperfect by
// nature: it protects against accidental disclosure, not a hostile manager. The backend validates every value.

export const SENSITIVE_INPUT_REPLY = "For privacy, enter personal details in the secure staff fields below, not in the chat message.";
export const SENSITIVE_INPUT_CATEGORY = "sensitive_input_blocked";

// Format characters (zero-width, bidi, soft hyphen), the combining grapheme joiner U+034F, Hangul fillers and variation selectors.
const INVISIBLE = /[\p{Cf}͏ᅟᅠ឴឵᠋-᠏ㅤﾠ︀-️]/gu;
// Common Cyrillic and Greek letters that look like Latin letters.
const LOOKALIKES = {
  "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X", "У": "Y", "І": "I", "Ѕ": "S", "Ј": "J",
  "а": "a", "в": "b", "е": "e", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p", "с": "c", "т": "t", "х": "x", "у": "y", "і": "i", "ѕ": "s", "ј": "j",
  "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X",
  "ο": "o", "ν": "v", "ι": "i", "κ": "k", "ρ": "p", "τ": "t", "υ": "u", "χ": "x",
};
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKES).join("")}]`, "g");
const STRONG_PASSPORT_WORDS = /\b(?:passport|document\s*(?:number|no\.?|num))\b/i;
const PASSPORT_WORDS = /\b(?:passport|document\s*(?:number|no\.?|num)|id)\b/i;
// A number clearly introduced as a report or booking reference, for example "show report id 123456", is not a passport number.
const REPORT_REFERENCE = /\b(?:saved\s+)?(?:report|booking)\s*(?:id|number|num|no\.?|ref(?:erence)?)?\s*[#:]?\s*\d{1,12}(?!\d)/gi;
// Date-shaped text (report or booking dates such as 2026-12-05) is not a passport number.
const DATE_SHAPE = /(?<![\d./-])\d{1,4}([/.-])\d{1,2}\1\d{1,4}(?![\d./-])/g;
const NI_NUMBER = /(?<![A-Z0-9])[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D](?![A-Z0-9])/i;
const POSTCODE = /(?<![A-Z0-9])[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}(?![A-Z0-9])/i;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
// A message that mentions a personal detail is checked for a date of birth or postcode even before staff management is opened.
const PERSONAL_DETAIL_CUE = /\b(?:born|birth\w*|dob|post\s*code|postcode|address|lives?\s+at)\b/i;
const MINIMUM_AGE_YEARS = 16;
// A two-digit year up to this many years after the current year is read as 20yy (a future or recent date, never a date of birth).
const TWO_DIGIT_FUTURE_WINDOW = 10;
const MIN_WHOLE_MESSAGE_DIGITS = 7;

function normalise(message) {
  return String(message ?? "").normalize("NFKC").replace(INVISIBLE, "").replace(LOOKALIKE_RE, (letter) => LOOKALIKES[letter]);
}

function digitCount(token) {
  return (token.match(/\d/g) || []).length;
}

function passportLike(token) {
  return token.length >= 6 && token.length <= 20 && (digitCount(token) >= 5 || /^TEST\d{4,}$/i.test(token));
}

// Joins number groups split by spaces, dots, hyphens or underscores ("1234 5678 9", "12-34-56", "A B 1 2 3").
function groups(text) {
  const out = [];
  let current = "";
  for (const raw of text.split(/\s+/)) {
    const token = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
    const bare = token.replace(/[.,\-_]/g, "");
    if (token && /^[A-Za-z0-9.,\-_]+$/.test(token) && bare && (/\d/.test(token) || bare.length <= 2)) current += bare;
    else { if (current) out.push(current); current = ""; }
  }
  if (current) out.push(current);
  return out;
}

function looksLikePassport(text) {
  const withoutReports = STRONG_PASSPORT_WORDS.test(text) ? text : text.replace(REPORT_REFERENCE, " ").replace(DATE_SHAPE, " ");
  const candidates = [...(withoutReports.match(/[A-Za-z0-9]{6,20}/g) || []), ...groups(withoutReports)].filter(passportLike);
  if (!candidates.length) return false;
  if (PASSPORT_WORDS.test(withoutReports)) return true;
  const whole = withoutReports.replace(/[\s.,;:!?'"()\-_/]+/g, "").toLowerCase();
  return candidates.some((token) => token.toLowerCase() === whole && (digitCount(token) >= MIN_WHOLE_MESSAGE_DIGITS || /^TEST\d{4,}$/i.test(token)));
}

function looksLikeNationalInsurance(text) {
  return NI_NUMBER.test(text) || groups(text).some((group) => NI_NUMBER.test(group));
}

function realDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

function fullYear(text, now) {
  const year = Number(text);
  if (text.length === 4) return year;
  return year > (now.getUTCFullYear() % 100) + TWO_DIGIT_FUTURE_WINDOW ? 1900 + year : 2000 + year;
}

function monthNumber(name) {
  const lower = name.toLowerCase();
  const index = lower.length >= 3 ? MONTHS.findIndex((month) => month.startsWith(lower)) : -1;
  return index + 1;
}

function looksLikeDateOfBirth(text, now) {
  const cutoff = new Date(Date.UTC(now.getUTCFullYear() - MINIMUM_AGE_YEARS, now.getUTCMonth(), now.getUTCDate()));
  const found = [];
  // dd/mm/yyyy and US mm/dd/yyyy, with two- or four-digit years.
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/g)) {
    const year = fullYear(m[4], now);
    found.push(realDate(year, Number(m[3]), Number(m[1])), realDate(year, Number(m[1]), Number(m[3])));
  }
  for (const m of text.matchAll(/(?<!\d)(\d{4})([/.-])(\d{1,2})\2(\d{1,2})(?!\d)/g)) found.push(realDate(Number(m[1]), Number(m[3]), Number(m[4])));
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)?[\s.\-/]+(?:of\s+)?([A-Za-z]{3,9})\.?,?[\s.\-/]+(\d{4}|\d{2})(?!\d)/g)) {
    const month = monthNumber(m[2]);
    if (month) found.push(realDate(fullYear(m[3], now), month, Number(m[1])));
  }
  for (const m of text.matchAll(/(?<![A-Za-z])([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)/g)) {
    const month = monthNumber(m[1]);
    if (month) found.push(realDate(Number(m[3]), month, Number(m[2])));
  }
  return found.some((date) => date && date <= cutoff);
}

/**
 * Returns true when the message must be blocked. Passport and National Insurance patterns always apply.
 * `staffDraft` is the advisory client flag that a staff conversation is active (the chat sets it once staff
 * management is opened and until the chat is reset); the date-of-birth and postcode patterns apply once it is set, or earlier when the message also names a
 * personal detail (born, birth, birthday, DOB, postcode, post code, address, lives at).
 */
export function detectSensitiveInput(message, { staffDraft = false, now = new Date() } = {}) {
  const text = normalise(message);
  if (!text.trim()) return false;
  if (looksLikePassport(text) || looksLikeNationalInsurance(text)) return true;
  if (!staffDraft && !PERSONAL_DETAIL_CUE.test(text)) return false;
  return looksLikeDateOfBirth(text, now) || POSTCODE.test(text);
}
