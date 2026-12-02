export class ReadError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(status === 401 ? "Your access token is invalid or expired. Disconnect and connect with a fresh token."
      : status === 403 ? "Your current permissions do not allow this view. Assigned appointments may still be available."
      : status === 400 ? "These filters or page settings are invalid. Clear the filters and try again."
      : code === "AUTHENTICATION_UNAVAILABLE" ? "Identity provider settings are unavailable. Ask the administrator to configure authentication."
      : "The service is unavailable. Try again, or ask the administrator to check the connection and configuration.");
  }
}

export async function fetchRead<T>(path: string, token: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    headers: { Authorization: `Bearer ${token}` }, cache: "no-store", credentials: "omit", signal,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ReadError(response.status, body?.error?.code ?? "UNAVAILABLE");
  }
  return response.json() as Promise<T>;
}

/** Keep MySQL DECIMAL precision, including SUMs larger than JS safe integers. */
export function formatAmount(value: string): string {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("Invalid amount");
  const [whole, fraction = ""] = value.split(".");
  return `${BigInt(whole).toLocaleString("en-US")}.${fraction.padEnd(2, "0")}`;
}
