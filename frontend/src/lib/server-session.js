import { cache } from "react";
import { cookies } from "next/headers";

// Validate the HttpOnly session with Flask once per server request.
// React cache() shares the result between the dashboard layout and page.
export const getServerUser = cache(async () => {
  const backendApiUrl = process.env.BACKEND_API_URL?.replace(/\/$/, "");

  if (!backendApiUrl) {
    console.error("BACKEND_API_URL is not configured.");
    return null;
  }

  const cookieStore = await cookies();
  const token = cookieStore.get("rfs_session")?.value;

  if (!token) return null;

  try {
    const response = await fetch(`${backendApiUrl}/auth/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
    });

    if (!response.ok) return null;

    const data = await response.json();
    return data?.user || null;
  } catch (error) {
    console.error("Dashboard authentication check failed:", error);
    return null;
  }
});
