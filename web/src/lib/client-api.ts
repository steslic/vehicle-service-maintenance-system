import { actionFeedback, type ActionReason } from "./action-feedback";
export class ReadError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(status === 401 ? "Your session is invalid or expired. Sign in again."
      : status === 403 ? "Your current permissions do not allow this view. Assigned appointments may still be available."
      : status === 400 ? "These filters or page settings are invalid. Clear the filters and try again."
      : status === 404 ? "This record was not found or is outside your assigned records."
      : code === "GRID_RESULTS_CHANGED" ? "Records moved between pages while you were browsing. Try again to reload the current records, or refresh the view."
      : code === "AUTHENTICATION_UNAVAILABLE" ? "Identity provider settings are unavailable. Ask the administrator to configure authentication."
      : code === "GUI_METADATA_UNAVAILABLE" ? "Screen configuration is unavailable. Ask the administrator to finish GUI setup."
      : "The service is unavailable. Try again, or ask the administrator to check the connection and configuration.");
  }
}

export class ActionError extends Error {
  constructor(readonly status: number, readonly code: string, reason?: unknown) {
    super(typeof reason === "string" && Object.hasOwn(actionFeedback, reason) ? actionFeedback[reason as ActionReason]
      : status === 401 ? "Your session expired. Sign in again."
      : status === 403 ? "This action is no longer permitted. Refresh to check your current access."
      : status === 409 ? "The record or workflow conditions changed. Refresh before trying again."
      : status === 400 ? "The workflow input was rejected. Check your values and the current record."
      : status === 404 ? "The record is no longer available. Refresh to continue."
      : "The operation outcome could not be confirmed. Refresh the record before trying again.");
  }
}

export async function submitRecordAction(body: { resource: string; recordId: number; actionId: string; expectedStatus: string; parameters: Record<string, unknown> }, signal?: AbortSignal) {
  let response: Response;
  try {
    response = await fetch("/api/workflow/actions", { method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  } catch { throw new ActionError(0, "WORKFLOW_OUTCOME_UNCONFIRMED"); }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ActionError(response.status, data?.error?.code ?? "WORKFLOW_OUTCOME_UNCONFIRMED", data?.error?.reason);
  if (data?.status !== "completed" || data?.recordId !== body.recordId) throw new ActionError(0, "WORKFLOW_OUTCOME_UNCONFIRMED");
  return { warnings: data.warnings === true };
}

export async function fetchRead<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store", credentials: "same-origin", signal,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ReadError(response.status, body?.error?.code ?? "UNAVAILABLE");
  }
  return response.json() as Promise<T>;
}

export async function createAppointment(actionId: string, parameters: Record<string, unknown>, signal?: AbortSignal) {
  let response: Response;
  try {
    response = await fetch("/api/workflow/actions", { method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ intent: "create", resource: "appointments", actionId, parameters }), signal });
  } catch { throw new ActionError(0, "WORKFLOW_OUTCOME_UNCONFIRMED"); }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ActionError(response.status, data?.error?.code ?? "WORKFLOW_OUTCOME_UNCONFIRMED", data?.error?.reason);
  if (data?.status !== "completed" || data?.entityType !== "ServiceAppointment" || typeof data.recordId !== "number"
      || !Number.isSafeInteger(data.recordId) || data.recordId < 1 || data.recordId > 2147483647) throw new ActionError(0, "WORKFLOW_OUTCOME_UNCONFIRMED");
  return { warnings: data.warnings === true, recordId: data.recordId as number };
}

/** Keep MySQL DECIMAL precision, including SUMs larger than JS safe integers. */
export function formatAmount(value: string): string {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("Invalid amount");
  const [whole, fraction = ""] = value.split(".");
  return `${BigInt(whole).toLocaleString("en-US")}.${fraction.padEnd(2, "0")}`;
}
