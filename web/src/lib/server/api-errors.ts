import "server-only";
import type { ActionReason } from "../action-feedback";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly reason?: ActionReason,
  ) {
    super(message);
  }
}

export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    const response = jsonResponse({ error: { code: error.code, message: error.message, ...(error.reason ? { reason: error.reason } : {}) } }, error.status);
    if (error.status === 401) response.headers.set("WWW-Authenticate", "Bearer");
    return response;
  }
  // Native read authorization is an independent gate. Do not disclose object,
  // account, grant, or driver details in this response or application logs.
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (["ER_TABLEACCESS_DENIED_ERROR", "ER_COLUMNACCESS_DENIED_ERROR", "ER_PROCACCESS_DENIED_ERROR"].includes(String(code))) {
    return jsonResponse({ error: { code: "FORBIDDEN", message: "Access denied." } }, 403);
  }
  return jsonResponse(
    { error: { code: "DATABASE_UNAVAILABLE", message: "Service temporarily unavailable." } },
    503,
  );
}
