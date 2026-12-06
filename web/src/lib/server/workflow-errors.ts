import "server-only";
import type { ActionReason } from "../action-feedback";
import { ApiError } from "./api-errors";

export function workflowDatabaseError(error: unknown, callStarted: boolean): ApiError {
  const number = error && typeof error === "object" && "errno" in error ? Number(error.errno) : NaN;
  const reasons: Partial<Record<number, ActionReason>> = {1452:"INVALID_REFERENCE",1062:"DUPLICATE_RECORD",1169:"DUPLICATE_RECORD",
    54001:"SCHEDULE_CONFLICT",54002:"INVALID_TRANSITION",54003:"FINANCIAL_LOCK",54004:"INSUFFICIENT_STOCK",54005:"RELATED_STATE_CONFLICT",54007:"FINANCIAL_TOTAL"};
  if ((number >= 51001 && number <= 51010) || [1048, 1264, 1265, 1292, 1364, 1452, 3140, 3141, 3143, 3146, 3819].includes(number)) {
    return new ApiError(400, "WORKFLOW_VALIDATION_FAILED", "The workflow input is invalid.", reasons[number]);
  }
  if ((number >= 52001 && number <= 52010) || [1142, 1143, 1227, 1370].includes(number)) {
    return new ApiError(403, "FORBIDDEN", "Access denied.");
  }
  if (number >= 53001 && number <= 53007) return new ApiError(404, "RECORD_NOT_FOUND", "The required record was not found.");
  if ((number >= 54001 && number <= 54007) || [1062, 1169, 1451, 1205, 1213].includes(number)) {
    return new ApiError(409, "WORKFLOW_CONFLICT", "Refresh the record and resolve the workflow conflict before retrying.", reasons[number]);
  }
  if (number >= 59001 && number <= 59003) return new ApiError(500, "WORKFLOW_FAILED", "The workflow operation failed.");
  // Unexpected CALL failures (including connection loss/timeouts) can occur
  // after commit. Never claim rollback or automatically replay a mutation.
  return callStarted
    ? new ApiError(503, "WORKFLOW_OUTCOME_UNCONFIRMED", "The operation outcome could not be confirmed. Refresh before retrying.")
    : new ApiError(503, "DATABASE_UNAVAILABLE", "Service temporarily unavailable.");
}
