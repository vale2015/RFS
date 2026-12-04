import { redirect } from "next/navigation";
import DashboardAccessGuard from "@/components/auth/DashboardAccessGuard";
import SessionProvider from "@/components/auth/SessionProvider";
import Sidebar from "@/components/layout/sidebar";
import Topbar from "@/components/layout/topbar";
import { getServerUser } from "@/lib/server-session";
import { getISODateInTimeZone } from "@/utils/DateFormat";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }) {
  const user = await getServerUser();
  if (!user) redirect("/");

  return (
    <SessionProvider initialUser={user}>
      <DashboardAccessGuard>
        <div className="dashboard-app">
          <div className="dashboard-shell">
            <Sidebar today={getISODateInTimeZone()} />
            <div className="dashboard-main-area">
              <Topbar />
              <main className="dashboard-page">
                <div className="dashboard-container">{children}</div>
              </main>
            </div>
          </div>
        </div>
      </DashboardAccessGuard>
    </SessionProvider>
  );
}
