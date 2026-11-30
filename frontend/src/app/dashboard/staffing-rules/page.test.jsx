import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test, vi } from "vitest";
import StaffingRulesPage from "./page";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("Management shows a fixed annual salary rather than a 0.00 hourly rate", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { staffing_rules: [], staff_roles: [
    { id: 1, role_name: "General Manager", department: "Management", pay_type: "fixed", annual_salary: "52000.00", hourly_rate: null, standard_shift_hours: "8" },
    { id: 2, role_name: "Waiter", department: "Front of house", pay_type: "hourly", annual_salary: null, hourly_rate: "12.50", standard_shift_hours: "8" },
  ] } }) }));
  render(<StaffingRulesPage />);
  expect(await screen.findByText("Fixed annual salary, £52,000.00")).toBeInTheDocument();
  expect(screen.getByText("£12.50")).toBeInTheDocument();
  expect(screen.queryByText("£0.00")).not.toBeInTheDocument();
});
