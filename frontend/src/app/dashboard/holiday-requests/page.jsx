"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import RoleGate from "@/components/auth/RoleGate";
import HolidayRequests from "@/components/staff/HolidayRequests";
import useSession from "@/hooks/useSession";
import { PERMISSIONS, hasPermission } from "@/lib/permissions";

function Content() {
  const { user } = useSession();
  const params = useSearchParams();
  const request = Number.parseInt(params.get("request") || "", 10);
  return <HolidayRequests canDecide={hasPermission(user, PERMISSIONS.DECIDE_HOLIDAY_REQUESTS)} initialTab={params.get("tab") === "decide" ? "decide" : "mine"} focusId={Number.isInteger(request) && request > 0 ? request : null} />;
}

export default function Page() {
  return <RoleGate permission={PERMISSIONS.REQUEST_HOLIDAY}><Suspense fallback={<p aria-live="polite">Loading…</p>}><Content /></Suspense></RoleGate>;
}
