import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test, vi } from "vitest";
import HomePage from "./page";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("./login-redesign.css", () => ({}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

test.each(["manager", "supervisor", "staff"])("a %s sign-in lands on /dashboard", async (role) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ user: { role } }) }));
  const user = userEvent.setup();
  render(<HomePage />);
  await user.type(screen.getByLabelText(/email/i), "someone@example.com");
  await user.type(screen.getByLabelText(/^password/i), "a-long-private-password");
  await user.click(screen.getByRole("button", { name: /sign in|log in/i }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/dashboard"));
  expect(router.replace).not.toHaveBeenCalledWith("/dashboard/profile");
  expect(router.replace).toHaveBeenCalledTimes(1);
  expect(router.refresh).not.toHaveBeenCalled();
  expect(router.prefetch).toHaveBeenCalledWith("/dashboard");
});
