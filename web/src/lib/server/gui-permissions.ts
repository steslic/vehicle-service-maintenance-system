import "server-only";
import type { GuiPermissions } from "../gui-permissions";
import { ApiError } from "./api-errors";
import { authorizedReadSnapshot } from "./read-authorization";
import { scopeForRole, type ReadResource } from "./read-policy";
import { maintenanceOperations, maintenanceSchemas } from "./maintenance-bindings";
import { permittedProcedures } from "./metadata";
import type { WorkflowActor } from "./workflow-contract";

export function getGuiPermissions(actor: WorkflowActor): Promise<GuiPermissions> {
  return authorizedReadSnapshot("metadata", {...actor, resource:"metadata"}, async (connection, scope) => {
    const permitted = await permittedProcedures(connection, actor.userId);
    const canView = (resource: ReadResource) => {
      try { scopeForRole(scope.roleType, resource); return true; }
      catch (error) { if (error instanceof ApiError && error.status === 403) return false; throw error; }
    };
    const resources: string[] = (["dashboard", "appointments", "repairs", "parts", "invoices", "audit", "history"] as const).filter(canView);
    const maintenance: GuiPermissions["maintenance"] = {};
    for (const resource of Object.keys(maintenanceSchemas) as (keyof typeof maintenanceSchemas)[]) {
      const view = canView(resource);
      const operations = Object.entries(maintenanceOperations).filter(([name,binding]) => view && binding.resource === resource && permitted.has(name));
      maintenance[resource] = {view, create: operations.some(([,binding]) => binding.mode === "create")
        || resource === "appointments" && view && permitted.has("sp_CreateServiceAppointment"),
        edit:operations.some(([,binding]) => binding.mode === "edit"), remove:operations.some(([,binding]) => binding.mode === "delete")};
    }
    // The temporal reader adds its exact delegated procedure to the read policy.
    if (canView("audit") && permitted.has("sp_ListAuditTrailForActor")) resources.push("audit-trail");
    return {resources, maintenance};
  });
}
