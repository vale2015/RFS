import { ROLES } from "./permissions.js";

export const CHATBOT_SKELETON = Object.freeze({
  phase: "skeleton",
  conversation_enabled: false,
  business_tools_enabled: false,
});

// #85: the assistant is open to every role that has at least one self-service permission or is Management.
const CHATBOT_ENTRY_PERMISSIONS = ["view_own_documents", "view_own_payslips", "view_own_shifts"];

// Returns the verified user's role and permissions from /auth/me; each chatbot intent is then checked against them.
export async function verifyChatbotUser({ token, backendApiUrl, fetchImpl = fetch }) {
  if (!token) {
    return { status: 401, error: "Authentication required." };
  }
  if (!backendApiUrl) {
    return { status: 503, error: "Assistant authentication is unavailable." };
  }

  try {
    const response = await fetchImpl(`${backendApiUrl.replace(/\/$/, "")}/auth/me`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });

    if (response.status === 401) {
      return { status: 401, error: "Authentication required." };
    }
    if (!response.ok) {
      return { status: 503, error: "Unable to verify assistant access." };
    }

    const data = await response.json();
    const role = data?.user?.role;
    const permissions = Array.isArray(data?.user?.permissions) ? data.user.permissions.filter((item) => typeof item === "string") : [];
    const known = Object.values(ROLES).includes(role);
    if (!known || !(role === ROLES.MANAGER || permissions.some((item) => CHATBOT_ENTRY_PERMISSIONS.includes(item)))) {
      return { status: 403, error: "The assistant is not available for this account." };
    }
    return { status: 200, userId: data.user.id, role, permissions };
  } catch {
    return { status: 503, error: "Unable to verify assistant access." };
  }
}

// Management-only access, kept for callers that still need the original gate.
export async function verifyChatbotManager(options) {
  const access = await verifyChatbotUser(options);
  if (access.status === 200 && access.role !== ROLES.MANAGER) {
    return { status: 403, error: "The assistant preview is for managers only." };
  }
  return access.status === 200 ? { status: 200, userId: access.userId } : access;
}
