import { afterEach, beforeEach, expect, test, vi } from "vitest";

const jar = vi.hoisted(() => ({ token: undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (jar.token ? { value: jar.token } : undefined) }) }));

import { getServerUser } from "./server-session";

beforeEach(() => { process.env.BACKEND_API_URL = "https://api.test/"; vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); jar.token = undefined; });

test("no cookie means no user and no backend call", async () => {
  const f = vi.fn(); vi.stubGlobal("fetch", f);
  expect(await getServerUser()).toBeNull();
  expect(f).not.toHaveBeenCalled();
});

test("returns the backend user using the bearer token", async () => {
  jar.token = "tok";
  const f = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ user: { id: 1 } }) }); vi.stubGlobal("fetch", f);
  expect(await getServerUser()).toEqual({ id: 1 });
  expect(f.mock.calls[0][0]).toBe("https://api.test/auth/me");
  expect(f.mock.calls[0][1].headers.Authorization).toBe("Bearer tok");
});

test("rejected or failing sessions return null", async () => {
  jar.token = "tok";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  expect(await getServerUser()).toBeNull();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
  expect(await getServerUser()).toBeNull();
});
