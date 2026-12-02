"use client";

import { useEffect, useState } from "react";
import { fetchRead, ReadError } from "@/lib/client-api";

type Result<T> = { key: string; token: string; data?: T; error?: Error };
export function useProtectedRead<T>(path: string, token: string, revision: number) {
  const [result, setResult] = useState<Result<T>>();
  const key = `${path}:${revision}`;
  useEffect(() => {
    if (!token) { setResult(undefined); return; }
    const controller = new AbortController();
    fetchRead<T>(path, token, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ key, token, data }); },
      (error: Error) => { if (!controller.signal.aborted) setResult({ key, token, error: error instanceof ReadError ? error : new ReadError(0, "UNAVAILABLE") }); },
    );
    return () => controller.abort();
  }, [path, token, key]);
  // Never show results from an old identity, filter, or refresh while fetching.
  return result?.key === key && result.token === token ? result : undefined;
}

export function ReadState({ connected, error, retry }: { connected: boolean; error?: Error; retry: () => void }) {
  const denied = error instanceof ReadError && error.status === 403;
  return <section className="panel py-12 text-center" role={error ? "alert" : "status"} aria-live="polite">
    <h2 className="text-xl font-semibold">{!connected ? "Connect to view operations" : error ? denied ? "Access restricted" : "Unable to load this view" : "Loading operations…"}</h2>
    <p className="mx-auto mt-3 max-w-xl text-slate-600">{!connected ? "Supply your identity provider’s API access token above to load current shop data."
      : error?.message ?? "Fetching the latest authorized records."}</p>
    {error && <button className="button-secondary mt-5" onClick={retry}>Try again</button>}
  </section>;
}
