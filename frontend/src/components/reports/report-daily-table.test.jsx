import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import ReportDailyTable from "./report-daily-table";

afterEach(cleanup);

const row = { date: "2026-12-05", day_of_week: "Saturday", status: "Open", predicted_covers: 80, staffing: { total_staff_assignments: 6, roles: [{ role: "Chef", required_staff: 2 }] }, estimated_labour_cost: 400, warnings: [] };

test("daily table has no weather or events columns for new reports", () => {
  render(<ReportDailyTable report={{ metadata: { currency: "GBP" }, daily_breakdown: [row] }} />);
  expect(screen.queryByRole("columnheader", { name: /weather|events/i })).not.toBeInTheDocument();
  expect(screen.getAllByRole("columnheader")).toHaveLength(6);
});

test("old saved reports that still carry weather and events keys render without those columns", () => {
  const old = { ...row, weather: { available: true, condition: "Rain" }, events: { available: true, event_count: 2 } };
  render(<ReportDailyTable report={{ metadata: { currency: "GBP" }, daily_breakdown: [old] }} />);
  expect(screen.queryByText("Rain")).not.toBeInTheDocument();
  expect(screen.queryByText(/2 events/)).not.toBeInTheDocument();
  expect(screen.getAllByRole("cell")).toHaveLength(5);
});
