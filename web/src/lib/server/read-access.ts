import "server-only";
import { authenticateWorkflowActor } from "./workflow-auth";
import type { ReadAccess } from "./read-policy";

/** Identity context only; readers enforce policy in their own data snapshot. */
export async function requireBusinessReadAccess<R extends "appointments" | "dashboard" | "repairs" | "parts" | "invoices">(request: Request, resource: R): Promise<ReadAccess<R>> {
  return { ...await authenticateWorkflowActor(request), resource };
}

export type MetadataReadAccess = ReadAccess<"metadata">;

export async function requireMetadataReadAccess(request: Request): Promise<MetadataReadAccess> {
  return { ...await authenticateWorkflowActor(request), resource: "metadata" };
}

export async function requireAuditReadAccess<R extends "audit" | "history">(request: Request, resource: R): Promise<ReadAccess<R>> {
  return { ...await authenticateWorkflowActor(request), resource };
}
