import { API_BASE } from "@/lib/api";

async function parse(response) {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.error;
    const error = new Error((typeof detail === "string" ? detail : detail?.message) || "The request failed.");
    error.status = response.status;
    error.code = detail?.code;
    error.fields = detail?.fields || {};
    throw error;
  }
  return data;
}

// Own-data routes: the server takes the requester from the session, so no user id is ever sent.
export const holidayApi = {
  list: () => fetch(`${API_BASE}/me/holiday-requests`, { cache: "no-store" }).then(parse),
  create: (body) => fetch(`${API_BASE}/me/holiday-requests`, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(parse),
  cancel: (id) => fetch(`${API_BASE}/me/holiday-requests/${Number(id)}/cancel`, { method: "POST", cache: "no-store" }).then(parse),
  // Management only (server enforces DECIDE_HOLIDAY_REQUESTS); the server already leaves out the user's own requests.
  listPending: () => fetch(`${API_BASE}/holiday-requests?status=pending`, { cache: "no-store" }).then(parse),
  approve: (id) => fetch(`${API_BASE}/holiday-requests/${Number(id)}/approve`, { method: "POST", cache: "no-store" }).then(parse),
  reject: (id, reason) => fetch(`${API_BASE}/holiday-requests/${Number(id)}/reject`, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) }).then(parse),
};

const parseDay = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value || "") ? new Date(`${value}T12:00:00Z`) : null);

// Mirrors the server rule (PM decision 8): Tuesday to Sunday count, Monday does not, a half day takes 0.5 off.
// Returns { days } or { message }. The server stays the authority.
export function countHolidayDays(start, end, startHalf, endHalf) {
  const first = parseDay(start); const last = parseDay(end);
  if (!first || !last) return { message: "Choose a start and an end date to see the counted days." };
  if (last < first) return { message: "The end date must not be before the start date." };
  let total = 0;
  for (let day = new Date(first); day <= last; day.setUTCDate(day.getUTCDate() + 1)) if (day.getUTCDay() !== 1) total += 1;
  const closed = (date) => date.getUTCDay() === 1;
  if (startHalf && closed(first)) return { message: "A half day cannot fall on a Monday (the restaurant is closed)." };
  if (endHalf && closed(last)) return { message: "A half day cannot fall on a Monday (the restaurant is closed)." };
  if (start === end && startHalf && endHalf) return { message: "A single day cannot be two half days." };
  total -= 0.5 * (Number(Boolean(startHalf)) + Number(Boolean(endHalf)));
  if (total <= 0) return { message: "No counted days: Mondays (restaurant closed) are not deducted. Choose at least one Tuesday to Sunday." };
  return { days: total };
}
