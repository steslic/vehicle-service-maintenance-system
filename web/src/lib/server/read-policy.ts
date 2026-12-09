import "server-only";
import policy from "./read-policy.json";
import { ApiError } from "./api-errors";

export type ReadResource = "maintenance" | "catalog-maintenance" | "appointments" | "appointment-options" | "dashboard" | "repairs" | "parts" | "invoices" | "metadata" | "audit" | "history"
  | "regions" | "customers" | "vehicles" | "technicians" | "estimates" | "estimate-lines" | "invoice-lines" | "parts-usage" | "service-history" | "workload" | "accounts";
export type ReadScope = "shop" | "assigned" | "workflow";
export type ReadAccess<R extends ReadResource = ReadResource> = Readonly<{ userId: number; resource: R }>;

// Scope kinds supported by the query implementations, not role permissions.
const supported: Record<ReadResource, readonly ReadScope[]> = {
  maintenance: ["shop"], "catalog-maintenance": ["shop"], appointments: ["shop", "assigned"], "appointment-options": ["shop"], dashboard: ["shop"], metadata: ["workflow"], audit: ["shop"], history: ["shop"],
  repairs: ["shop", "assigned"], parts: ["shop"], invoices: ["shop"],
  regions: ["shop"], customers: ["shop"], vehicles: ["shop"], technicians: ["shop"], estimates: ["shop"],
  "estimate-lines": ["shop"], "invoice-lines": ["shop"], "parts-usage": ["shop"],
  "service-history": ["shop"], workload: ["shop"], accounts: ["shop"],
};
function invalidPolicy(): never {
  throw new ApiError(503, "READ_AUTHORIZATION_UNAVAILABLE", "Service temporarily unavailable.");
}

/** Deny by default. Role grants are reviewed data, separate from API handlers. */
export function scopeForRole(role: string, resource: ReadResource, document: unknown = policy): ReadScope {
  if (!document || typeof document !== "object" || Array.isArray(document)) invalidPolicy();
  const config = document as Record<string, unknown>;
  if (config.version !== 1 || Object.keys(config).some((key) => !["version", "roles"].includes(key))
      || !config.roles || typeof config.roles !== "object" || Array.isArray(config.roles)) invalidPolicy();
  const roles = config.roles as Record<string, unknown>;
  for (const [name, grants] of Object.entries(roles)) {
    if (!name.trim() || name.length > 30 || !grants || typeof grants !== "object" || Array.isArray(grants)) invalidPolicy();
    for (const [target, scope] of Object.entries(grants)) {
      if (!Object.hasOwn(supported, target) || typeof scope !== "string"
          || !supported[target as ReadResource].includes(scope as ReadScope)) invalidPolicy();
    }
  }
  if (!Object.hasOwn(roles, role)) throw new ApiError(403, "FORBIDDEN", "Access denied.");
  const grants = roles[role] as Record<string, ReadScope>;
  if (!Object.hasOwn(grants, resource)) throw new ApiError(403, "FORBIDDEN", "Access denied.");
  return grants[resource];
}
