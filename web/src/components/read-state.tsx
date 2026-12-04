"use client";

import { useEffect, useState } from "react";
import { fetchRead, ReadError } from "@/lib/client-api";

type Result<T> = { key: string; data?: T; error?: Error };
export function useProtectedRead<T>(path: string, authenticated: boolean, generation: number, revision: number, expire: () => void) {
  const [result, setResult] = useState<Result<T>>();
  const key = `${path}:${generation}:${revision}`;
  useEffect(() => {
    if (!authenticated) { setResult(undefined); return; }
    const controller = new AbortController();
    fetchRead<T>(path, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ key, data }); },
      (error: Error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ReadError && error.status === 401) { expire(); return; }
        setResult({ key, error: error instanceof ReadError ? error : new ReadError(0, "UNAVAILABLE") });
      },
    );
    return () => controller.abort();
  }, [path, authenticated, key, expire]);
  // Never show results from an old identity, filter, or refresh while fetching.
  return authenticated && result?.key === key ? result : undefined;
}

export function ReadState({ connected, error, retry }: { connected: boolean; error?: Error; retry: () => void }) {
  const denied = error instanceof ReadError && error.status === 403;
  const configuration = error instanceof ReadError && error.code === "GUI_METADATA_UNAVAILABLE";
  return <section className="panel py-12 text-center" role={error ? "alert" : "status"} aria-live="polite">
    <h2 className="text-xl font-semibold">{!connected ? "Sign in to view operations" : error ? denied ? "Access restricted" : configuration ? "Screen configuration unavailable" : "Unable to load this view" : "Loading operations…"}</h2>
    <p className="mx-auto mt-3 max-w-xl text-slate-600">{!connected ? "Select Sign In above to continue through your identity provider."
      : error?.message ?? "Fetching the latest authorized records."}</p>
    {error && <button className="button-secondary mt-5" onClick={retry}>Try again</button>}
  </section>;
}
