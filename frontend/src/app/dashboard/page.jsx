import { redirect } from "next/navigation";

import DashboardContent from "@/components/dashboard/dashboardContent";
import { getServerUser } from "@/lib/server-session";


// Ensure the authenticated dashboard is never statically cached.
export const dynamic = "force-dynamic";


// Protected dashboard page. The user comes from the request-cached session
// check shared with the dashboard layout, so /auth/me is called once.
export default async function DashboardPage() {
  const user = await getServerUser();

  // Your login page is "/", not "/login".
  if (!user) {
    redirect("/");
  }

  return <DashboardContent user={user} />;
}
