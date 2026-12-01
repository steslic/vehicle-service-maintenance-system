import "server-only";
import { ApiError } from "./api-errors";

export type AuditFilters = { entityType?: string; entityId?: number };

export function parseAuditFilters(params: URLSearchParams): AuditFilters {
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
    return { entityType, entityId };
  }
  return entityType === undefined ? {} : { entityType };
}
