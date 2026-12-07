"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { GuiPermissions } from "@/lib/gui-permissions";
import { useProtectedRead } from "./read-state";

export type SessionState = {
  authenticated: boolean;
  loading: boolean;
  generation: number;
  expiresAt?: number;
  error?: string;
  canSignOut?: boolean;
  permissions?: GuiPermissions;
};
const initial: SessionState = { authenticated: false, loading: true, generation: 0 };
const AccessContext = createContext({ ...initial, refresh: async () => {}, expire: () => {} });
export const useAccessSession = () => useContext(AccessContext);

export function AccessProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>(initial);
  const pending = useRef<AbortController | undefined>(undefined);
  const expire = useCallback(() => {
    pending.current?.abort();
    setSession((previous) => ({ authenticated: false, loading: false, canSignOut: true,
      generation: previous.generation + 1, error: "Your session expired. Sign in again." }));
  }, []);
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setSession((previous) => ({ ...previous, authenticated: false, loading: true, generation: previous.generation + 1 }));
    try {
      const response = await fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store", signal: controller.signal });
      if (controller.signal.aborted) return;
      if (response.status === 401) { expire(); return; }
      if (response.status === 403) {
        setSession((previous) => ({ authenticated: false, loading: false, canSignOut: true, generation: previous.generation + 1,
          error: "Your account access has changed. Sign out or ask the administrator to review your access." }));
        return;
      }
      if (!response.ok) throw new Error("Sign in is unavailable. Retry or ask the administrator to check authentication settings.");
      const data: { authenticated: boolean; expiresAt?: number } = await response.json();
      if (controller.signal.aborted) return;
      setSession((previous) => ({ authenticated: data.authenticated === true, loading: false, canSignOut: data.authenticated === true,
        generation: previous.generation + 1, expiresAt: data.expiresAt }));
    } catch (error) {
      if (!controller.signal.aborted) setSession((previous) => ({ ...previous, authenticated: false, loading: false,
        error: error instanceof Error ? error.message : "Sign in is unavailable." }));
    }
  }, [expire]);
  useEffect(() => {
    void refresh();
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onFocus);
    return () => { pending.current?.abort(); window.removeEventListener("focus", onFocus); window.removeEventListener("pageshow", onFocus); };
  }, [refresh]);
  useEffect(() => {
    if (!session.authenticated || !session.expiresAt) return;
    const timeout = setTimeout(expire, Math.max(0, session.expiresAt * 1000 - Date.now()));
    return () => clearTimeout(timeout);
  }, [session.authenticated, session.expiresAt, expire]);
  const permissions = useProtectedRead<GuiPermissions>("/api/auth/permissions", session.authenticated, session.generation, 0, expire);

  return <AccessContext.Provider value={{ ...session, permissions:permissions?.data, refresh, expire }}>
    <section aria-label="Account session" className="border-b border-slate-200 bg-white px-5 py-4 sm:px-8">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
        <div aria-live="polite">
          <p className="text-sm font-semibold">{session.loading ? "Checking your session…" : session.authenticated ? "Signed in" : "Sign in to view shop operations"}</p>
          <p className="mt-1 text-sm text-slate-500">{session.error ?? "Your identity provider handles sign in. Your shop permissions apply to every request."}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!session.authenticated && <form action="/api/auth/login" method="post"><button className="button-primary" type="submit" disabled={session.loading}>Sign In</button></form>}
          {(session.authenticated || session.canSignOut) && <form action="/api/auth/logout" method="post"><button className="button-secondary" type="submit">Sign Out</button></form>}
          {session.error && <button className="button-secondary" onClick={() => { void refresh(); }}>Retry</button>}
        </div>
      </div>
    </section>
    {children}
  </AccessContext.Provider>;
}
