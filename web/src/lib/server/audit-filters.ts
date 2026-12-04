import "server-only";
import { ApiError } from "./api-errors";
import type { GridSort } from "../grid-contract";
import { parseGridSort } from "./grid-sort";
import { parseSearchFilters, positiveFilter, singleFilter, type SearchFilters } from "./search-filters";

export type AuditFilters = SearchFilters & { entityType?: string; entityId?: number; auditId?: number; action?: string; sort?: GridSort };

export function parseAuditFilters(params: URLSearchParams): AuditFilters {
  const result: AuditFilters = parseSearchFilters(params, "INVALID_AUDIT_FILTER");
  const sort = parseGridSort(params, "audit"); if (sort) result.sort = sort;
  const auditId = singleFilter(params, "auditId", "INVALID_AUDIT_FILTER");
  if (auditId !== undefined) result.auditId = positiveFilter(auditId, "INVALID_AUDIT_FILTER");
  const action = singleFilter(params, "action", "INVALID_AUDIT_FILTER");
  if (action !== undefined) {
    if (action.length > 50 || /[\u0000-\u001f\u007f]/.test(action)) throw new ApiError(400, "INVALID_AUDIT_FILTER", "Use a valid audit action.");
    result.action = action;
  }
  const entities = params.getAll("entityType");
  const ids = params.getAll("entityId");
  if (entities.length > 1 || ids.length > 1) {
    throw new ApiError(400, "INVALID_AUDIT_FILTER", "Audit filters must not be repeated.");
  }
  const entityType = entities[0];
  if (entityType !== undefined && (!entityType.trim() || entityType.length > 100)) {
    throw new ApiError(400, "INVALID_AUDIT_FILTER", "entityType must contain 1 to 100 characters.");
  }
  const id = ids[0];
  if (id !== undefined) {
    const entityId = Number(id);
    if (!entityType || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(entityId) || entityId > 2147483647) {
      throw new ApiError(400, "INVALID_AUDIT_FILTER", "entityId requires entityType and a positive 32-bit integer.");
    }
    return { ...result, entityType, entityId };
  }
  return entityType === undefined ? result : { ...result, entityType };
}
