import assert from "node:assert/strict";
import test from "node:test";

import { CHATBOT_SKELETON, verifyChatbotManager, verifyChatbotUser } from "./chatbot-access.mjs";

test("the skeleton never enables conversation or business tools", () => {
  assert.equal(CHATBOT_SKELETON.conversation_enabled, false);
  assert.equal(CHATBOT_SKELETON.business_tools_enabled, false);
});

test("chatbot access requires a cookie token", async () => {
  const result = await verifyChatbotManager({ token: "", backendApiUrl: "https://backend.example" });
  assert.equal(result.status, 401);
});

test("chatbot access uses the backend identity and only allows managers", async () => {
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push({ url, authorization: options.headers.Authorization });
    return { ok: true, status: 200, json: async () => ({ user: { id: 3, role: "supervisor" } }) };
  };
  const result = await verifyChatbotManager({ token: "test-token", backendApiUrl: "https://backend.example/", fetchImpl });
  assert.equal(result.status, 403);
  assert.deepEqual(seen, [{ url: "https://backend.example/auth/me", authorization: "Bearer test-token" }]);
});

test("a verified manager can read only the skeleton status", async () => {
  const result = await verifyChatbotManager({
    token: "test-token",
    backendApiUrl: "https://backend.example",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ user: { id: 7, role: "manager" } }) }),
  });
  assert.equal(result.status, 200);
  assert.equal(result.userId, 7);
  assert.equal(CHATBOT_SKELETON.business_tools_enabled, false);
});

test("expired tokens and backend failure fail closed", async () => {
  const expired = await verifyChatbotManager({
    token: "expired",
    backendApiUrl: "https://backend.example",
    fetchImpl: async () => ({ ok: false, status: 401 }),
  });
  const unavailable = await verifyChatbotManager({
    token: "test-token",
    backendApiUrl: "https://backend.example",
    fetchImpl: async () => { throw new Error("offline"); },
  });
  assert.equal(expired.status, 401);
  assert.equal(unavailable.status, 503);
});

test("#85 the role-aware gate returns role and permissions from /auth/me and denies unknown roles or permissionless users", async () => {
  const gate = (user) => verifyChatbotUser({ token: "t", backendApiUrl: "https://backend.example", fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ user }) }) });
  const staff = await gate({ id: 5, role: "staff", permissions: ["view_own_profile", "view_own_documents"] });
  assert.deepEqual(staff, { status: 200, userId: 5, role: "staff", permissions: ["view_own_profile", "view_own_documents"] });
  assert.equal((await gate({ id: 6, role: "supervisor", permissions: ["view_own_shifts"] })).status, 200);
  assert.equal((await gate({ id: 7, role: "manager", permissions: [] })).status, 200);
  assert.equal((await gate({ id: 8, role: "staff", permissions: ["view_own_profile"] })).status, 403);
  assert.equal((await gate({ id: 8, role: "staff" })).status, 403);
  assert.equal((await gate({ id: 9, role: "admin", permissions: ["view_own_documents"] })).status, 403);
  assert.equal((await verifyChatbotUser({ token: "", backendApiUrl: "https://backend.example" })).status, 401);
});
