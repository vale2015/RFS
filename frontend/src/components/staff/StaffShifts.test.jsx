import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test, vi } from "vitest";
import StaffShifts from "./StaffShifts";

afterEach(cleanup);

test("a shift on approved holiday shows the Holidays approved label; others do not", async () => {
  const person = { id: 1, name: "Ana Silva", job_role: "Waiter", pay_type: "hourly", hourly_wage: 12, total_hours: 16, shifts: [
    { date: "2026-12-22", start: "10:00", end: "18:00", hours: 8, holiday_approved: true },
    { date: "2026-12-23", start: "10:00", end: "18:00", hours: 8, holiday_approved: false },
  ] };
  render(<StaffShifts api={{ overview: vi.fn().mockResolvedValue({ staff: [person] }) }} initialPeriod={{ from: "2026-12-01", to: "2026-12-31" }} />);
  const labels = await screen.findAllByText("Holidays approved");
  expect(labels).toHaveLength(1);
  expect(labels[0].closest("tr")).toHaveTextContent("22 Dec");
});
