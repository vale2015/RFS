"use client";

import RoleGate from "@/components/auth/RoleGate";
import StaffShifts from "@/components/staff/StaffShifts";
import { PERMISSIONS } from "@/lib/permissions";

export default function Page() {
  return <RoleGate permission={PERMISSIONS.VIEW_STAFF_SHIFTS}><StaffShifts /></RoleGate>;
}
