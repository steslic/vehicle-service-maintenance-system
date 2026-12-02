"use client";

import { createContext, useContext, useState, type FormEvent, type ReactNode } from "react";

const AccessContext = createContext("");
export const useAccessToken = () => useContext(AccessContext);

export function AccessProvider({ children }: { children: ReactNode }) {
  // Tokens live only in memory; the server independently verifies every request.
  const [token, setToken] = useState("");
  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setToken(String(new FormData(form).get("token") ?? "").trim());
    form.reset();
  }
  return <AccessContext.Provider value={token}>
    <section aria-label="API access" className="border-b border-slate-200 bg-white px-5 py-4 sm:px-8">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
        {token ? <>
          <p className="text-sm text-slate-600">Access token supplied · permissions checked on every request</p>
          <button className="button-secondary" onClick={() => setToken("")}>Disconnect</button>
        </> : <form onSubmit={connect} className="flex w-full flex-wrap items-end gap-3">
          <div className="min-w-0 flex-1 basis-72">
            <label htmlFor="access-token" className="mb-1 block text-sm font-semibold">Connect with your OIDC API access token</label>
            <input id="access-token" name="token" type="password" required maxLength={12281} autoComplete="off" spellCheck={false}
              placeholder="Paste the access token from your identity provider" className="field w-full" aria-describedby="token-help" />
            <p id="token-help" className="mt-1 text-sm text-slate-500">Kept in memory until disconnect or reload. Use your provider’s API access token.</p>
          </div>
          <button className="button-primary" type="submit">Connect</button>
        </form>}
      </div>
    </section>
    {children}
  </AccessContext.Provider>;
}
