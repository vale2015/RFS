import { PERMISSIONS } from "./permissions.js";

const ROUTE_PERMISSIONS = {
  // Every signed-in role lands here; business widgets are gated separately by view_dashboard.
  "/dashboard": PERMISSIONS.VIEW_OWN_PROFILE,
  "/dashboard/bookings": PERMISSIONS.MANAGE_BOOKINGS,
  "/dashboard/createBooking": PERMISSIONS.MANAGE_BOOKINGS,
  "/dashboard/reservation-forecast": PERMISSIONS.VIEW_FORECASTS,
  "/dashboard/staff-forecast": PERMISSIONS.VIEW_FORECASTS,
  "/dashboard/forecast-accuracy": PERMISSIONS.VIEW_FORECASTS,
  "/dashboard/staffing-rules": PERMISSIONS.MANAGE_STAFFING_RULES,
  "/dashboard/reports": PERMISSIONS.VIEW_REPORTS,
  "/dashboard/staff": PERMISSIONS.MANAGE_STAFF_ACCOUNTS,
  "/dashboard/personal-documents": PERMISSIONS.VIEW_OWN_DOCUMENTS,
  "/dashboard/payslips": PERMISSIONS.VIEW_OWN_PAYSLIPS,
  "/dashboard/holiday-requests": PERMISSIONS.REQUEST_HOLIDAY,
  "/dashboard/staff-shifts": PERMISSIONS.VIEW_STAFF_SHIFTS,
  "/dashboard/profile": PERMISSIONS.VIEW_OWN_PROFILE,
  "/dashboard/settings": PERMISSIONS.VIEW_OWN_PROFILE,
};

export function dashboardPermission(pathname) {
  if (pathname === "/dashboard/reports/history" || pathname?.startsWith("/dashboard/reports/history/")) {
    return PERMISSIONS.VIEW_REPORTS;
  }
  return ROUTE_PERMISSIONS[pathname] || null;
}
