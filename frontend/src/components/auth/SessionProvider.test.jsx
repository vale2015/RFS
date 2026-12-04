import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test, vi } from "vitest";
import SessionProvider from "./SessionProvider";
import DashboardAccessGuard from "./DashboardAccessGuard";
import RoleGate from "./RoleGate";
import useSession from "@/hooks/useSession";
import { PERMISSIONS } from "@/lib/permissions";

const nav = vi.hoisted(() => ({ path: "/dashboard" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.path }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); nav.path = "/dashboard"; });

const manager = { id: 1, role: "manager", full_name: "Mia", permissions: Object.values(PERMISSIONS) };
const staff = { id: 2, role: "staff", full_name: "Sam", permissions: ["view_own_profile"] };

function Probe({ label }) {
  const { user, authenticated, loading, refreshSession } = useSession();
  return <button onClick={refreshSession}>{label}:{loading ? "loading" : authenticated ? user.full_name : "none"}</button>;
}

test("many useSession callers share one server user and make zero session requests", () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  render(<SessionProvider initialUser={manager}>{Array.from({ length: 12 }, (_, i) => <Probe key={i} label={`c${i}`} />)}</SessionProvider>);
  expect(screen.getAllByRole("button")).toHaveLength(12);
  expect(screen.getByText("c11:Mia")).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("without a server user a single request serves all callers", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ user: staff }) });
  vi.stubGlobal("fetch", fetchMock);
  render(<SessionProvider>{Array.from({ length: 12 }, (_, i) => <Probe key={i} label={`c${i}`} />)}</SessionProvider>);
  expect(screen.getByText("c0:loading")).toBeInTheDocument();
  await waitFor(() => expect(screen.getByText("c0:Sam")).toBeInTheDocument());
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("refreshSession triggers exactly one more request", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ user: { ...manager, full_name: "Mia B" } }) });
  vi.stubGlobal("fetch", fetchMock);
  render(<SessionProvider initialUser={manager}><Probe label="a" /><Probe label="b" /></SessionProvider>);
  await userEvent.setup().click(screen.getByText("a:Mia"));
  await waitFor(() => expect(screen.getByText("b:Mia B")).toBeInTheDocument());
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("a failed fetch exposes the error to callers", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "Session has expired." }) }));
  render(<SessionProvider><DashboardAccessGuard><p>page</p></DashboardAccessGuard></SessionProvider>);
  expect(await screen.findByText("Session has expired.")).toBeInTheDocument();
});

test("a new server user replaces the shared user", () => {
  const { rerender } = render(<SessionProvider initialUser={manager}><Probe label="a" /></SessionProvider>);
  rerender(<SessionProvider initialUser={staff}><Probe label="a" /></SessionProvider>);
  expect(screen.getByText("a:Sam")).toBeInTheDocument();
});

test("guard renders the permitted page on first render without Checking access", () => {
  vi.stubGlobal("fetch", vi.fn());
  nav.path = "/dashboard/staffing-rules";
  const { container } = render(<SessionProvider initialUser={manager}><DashboardAccessGuard><p>page</p></DashboardAccessGuard></SessionProvider>);
  expect(container).toHaveTextContent("page");
  expect(screen.queryByText(/Checking access/)).not.toBeInTheDocument();
});

test("guard renders AccessDenied on first render for a staff user on a manager page", () => {
  vi.stubGlobal("fetch", vi.fn());
  nav.path = "/dashboard/staffing-rules";
  render(<SessionProvider initialUser={staff}><DashboardAccessGuard><p>page</p></DashboardAccessGuard></SessionProvider>);
  expect(screen.queryByText("page")).not.toBeInTheDocument();
  expect(screen.queryByText(/Checking access/)).not.toBeInTheDocument();
});

test("Checking access shows only while a real fetch is pending", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ user: manager }) }));
  render(<SessionProvider><DashboardAccessGuard><p>page</p></DashboardAccessGuard></SessionProvider>);
  expect(screen.getByText(/Checking access/)).toBeInTheDocument();
  expect(await screen.findByText("page")).toBeInTheDocument();
});

test("RoleGate uses the shared user", () => {
  render(<SessionProvider initialUser={staff}><RoleGate roles={["manager"]}><p>secret</p></RoleGate></SessionProvider>);
  expect(screen.queryByText("secret")).not.toBeInTheDocument();
});
