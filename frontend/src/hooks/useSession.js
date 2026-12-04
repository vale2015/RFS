"use client";

import { useContext } from "react";
import { SessionContext } from "@/components/auth/SessionProvider";

const NO_PROVIDER = { user: null, loading: false, error: "", refreshSession: () => {} };

// Reads the session shared by SessionProvider; it never fetches on its own.
export default function useSession() {
  const { user, loading, error, refreshSession } = useContext(SessionContext) || NO_PROVIDER;
  return { user, permissions: user?.permissions || [], authenticated: Boolean(user), loading, error, refreshSession };
}
