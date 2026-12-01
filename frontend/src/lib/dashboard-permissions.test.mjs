import assert from "node:assert/strict";
import test from "node:test";

import { dashboardPermission } from "./dashboard-permissions.js";
import { hasPermission, PERMISSIONS } from "./permissions.js";

test("dashboard routes keep their page permissions", () => {
  const routes = new Map([
    ["/dashboard", PERMISSIONS.VIEW_OWN_PROFILE],
    ["/dashboard/bookings", PERMISSIONS.MANAGE_BOOKINGS],
    ["/dashboard/createBooking", PERMISSIONS.MANAGE_BOOKINGS],
    ["/dashboard/local-events", PERMISSIONS.VIEW_FORECASTS],
    ["/dashboard/reservation-forecast", PERMISSIONS.VIEW_FORECASTS],
    ["/dashboard/staff-forecast", PERMISSIONS.VIEW_FORECASTS],
    ["/dashboard/forecast-accuracy", PERMISSIONS.VIEW_FORECASTS],
    ["/dashboard/staffing-rules", PERMISSIONS.MANAGE_STAFFING_RULES],
    ["/dashboard/reports", PERMISSIONS.VIEW_REPORTS],
    ["/dashboard/reports/history", PERMISSIONS.VIEW_REPORTS],
    ["/dashboard/reports/history/1", PERMISSIONS.VIEW_REPORTS],
    ["/dashboard/staff", PERMISSIONS.MANAGE_STAFF_ACCOUNTS],
    ["/dashboard/personal-documents", PERMISSIONS.VIEW_OWN_DOCUMENTS],
    ["/dashboard/payslips", PERMISSIONS.VIEW_OWN_PAYSLIPS],
    ["/dashboard/staff-shifts", PERMISSIONS.VIEW_STAFF_SHIFTS],
    ["/dashboard/profile", PERMISSIONS.VIEW_OWN_PROFILE],
    ["/dashboard/settings", PERMISSIONS.VIEW_OWN_PROFILE],
  ]);

  for (const [path, permission] of routes) {
    assert.equal(dashboardPermission(path), permission, path);
  }
});

test("saved-report details deny a user without report access", () => {
  const permission = dashboardPermission("/dashboard/reports/history/1");
  assert.equal(hasPermission({ permissions: [PERMISSIONS.VIEW_OWN_PROFILE] }, permission), false);
  assert.equal(hasPermission({ permissions: [PERMISSIONS.VIEW_REPORTS] }, permission), true);
});

test("every access level lands on /dashboard without a denied page", () => {
  const manager = { permissions: [PERMISSIONS.VIEW_DASHBOARD, PERMISSIONS.VIEW_OWN_PROFILE] };
  const supervisor = { permissions: [PERMISSIONS.VIEW_DASHBOARD, PERMISSIONS.VIEW_OWN_PROFILE] };
  const staff = { permissions: [PERMISSIONS.VIEW_OWN_PROFILE] };
  const landing = dashboardPermission("/dashboard");
  for (const user of [manager, supervisor, staff]) assert.equal(hasPermission(user, landing), true);
  assert.equal(hasPermission(staff, PERMISSIONS.VIEW_DASHBOARD), false);
});
