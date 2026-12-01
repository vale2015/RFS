"use client";

import RoleGate from "@/components/auth/RoleGate";
import Payslips from "@/components/staff/Payslips";
import { PERMISSIONS } from "@/lib/permissions";

export default function Page() {
  return <RoleGate permission={PERMISSIONS.VIEW_OWN_PAYSLIPS}><Payslips /></RoleGate>;
}
