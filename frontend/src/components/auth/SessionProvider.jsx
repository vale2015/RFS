"use client";

import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";

export const SessionContext = createContext(null);

async function fetchSessionUser(signal) {
  const response = await fetch("/api/auth/session", { signal, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error || "Unable to verify session.");
  return data.user;
}

// Shares one server-validated user with every useSession caller.
// /api/auth/session is only requested when there is no server user or when
// refreshSession is called.
export default function SessionProvider({ initialUser = null, children }) {
  const [state, setState] = useState({
    user: initialUser,
    loading: !initialUser,
    error: "",
  });
  const [previousInitialUser, setPreviousInitialUser] = useState(initialUser);
  const [version, setVersion] = useState(0);
  const skipFirstFetch = useRef(Boolean(initialUser));

  // A fresh server user (for example after router.refresh) replaces local state.
  if (initialUser !== previousInitialUser) {
    setPreviousInitialUser(initialUser);
    setState({ user: initialUser, loading: !initialUser, error: "" });
  }

  const refreshSession = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    if (skipFirstFetch.current) {
      skipFirstFetch.current = false;
      return undefined;
    }
    const controller = new AbortController();
    fetchSessionUser(controller.signal)
      .then((user) => setState({ user, loading: false, error: "" }))
      .catch((error) => {
        if (error.name !== "AbortError") setState({ user: null, loading: false, error: error.message });
      });
    return () => controller.abort();
  }, [version]);

  const value = useMemo(() => ({ ...state, refreshSession }), [state, refreshSession]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
