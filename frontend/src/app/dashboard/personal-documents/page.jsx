"use client";

import RoleGate from "@/components/auth/RoleGate";
import PersonalDocuments from "@/components/staff/PersonalDocuments";
import { PERMISSIONS } from "@/lib/permissions";

export default function Page() {
  return <RoleGate permission={PERMISSIONS.VIEW_OWN_DOCUMENTS}><PersonalDocuments /></RoleGate>;
}
