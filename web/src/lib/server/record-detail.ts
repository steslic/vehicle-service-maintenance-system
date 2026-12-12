import "server-only";
import type { RowDataPacket } from "mysql2/promise";
import type { RecordDetail, RecordResource } from "../record-contract";
import { ApiError } from "./api-errors";
import { authorizedReadSnapshot } from "./read-authorization";
import type { ReadAccess } from "./read-policy";
import { readGuiCatalog } from "./gui-metadata";
import { recordSchemas, recordReadSource } from "./record-schema";
import { getActionMetadata } from "./metadata";
import { presentActions, type ResolvedAction } from "./workflow-presentation";
import { assignedRecordFilter } from "./assigned-records";
import { canEditMaintenanceRecord } from "./maintenance";
import { partLabels, partsUsagePartJoin } from "./maintenance-bindings";

function unavailable(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  return error instanceof ApiError && error.status === 403
    || ["ER_TABLEACCESS_DENIED_ERROR", "ER_COLUMNACCESS_DENIED_ERROR", "ER_PROCACCESS_DENIED_ERROR"].includes(code);
}

/** Same privacy projection and assignment boundary as the operational lists. */
export async function resolveRecordDetail(resource: RecordResource, recordId: number, access: ReadAccess<RecordResource>) {
  const schema = recordSchemas[resource];
  const { record, screen, canEdit, collections } = await authorizedReadSnapshot(resource, access, async (connection, scope) => {
    const source = recordReadSource(resource,scope);
    const assigned = assignedRecordFilter(resource, scope);
    const [rows] = await connection.execute<RowDataPacket[]>({
      sql: `SELECT ${source.projection} FROM ${source.from} WHERE ${schema.table}.${schema.id} = ?${assigned.clause ? ` AND ${assigned.clause}` : ""} LIMIT 1`, timeout: 5000,
    }, [recordId, ...assigned.values]);
    // An assigned reader cannot distinguish another person's record from absence.
    if (!rows.length) throw new ApiError(404, "RECORD_NOT_FOUND", "The record was not found.");
    const record = rows[0] as Record<string, string | number | null>;
    let canEdit = false;
    try { canEdit = await canEditMaintenanceRecord(connection, resource, record, access); }
    catch (error) { if (!unavailable(error)) throw error; }
    const catalog=await readGuiCatalog(connection);
    const collections: NonNullable<RecordDetail["collections"]>=[];
    if(resource==="repairs") {
      // Parent assignment was verified above, in this same read snapshot. Never
      // hydrate parts usage for a missing or another technician's repair.
      const [usage]=await connection.execute<RowDataPacket[]>({sql:`SELECT ${partLabels.number} AS partNumber, ${partLabels.name} AS partName,
        PartsUsage.QuantityUsed AS quantityUsed, PartsUsage.RecordedDateTime AS recordedDateTime
        FROM PartsUsage ${partsUsagePartJoin}
        WHERE PartsUsage.RepairID=? ORDER BY PartsUsage.PartsUsageID ASC LIMIT 101`,timeout:5000},[recordId]);
      collections.push({...catalog.repairPartsCollection(),records:usage.slice(0,100),truncated:usage.length>100});
    }
    return { record, canEdit, screen: catalog.screen(resource), collections };
  });
  const detail: RecordDetail = { resource, recordId, entityType: schema.entityType, title: screen.title,
    record, canEdit, fields: screen.fields, ...(collections.length ? {collections} : {}),
    workflow: { availability: resource === "parts" ? "read-only" : "ready", actions: [] } };
  let actions: ResolvedAction[] = [];
  if (resource !== "parts") {
    try {
      const { metadata, executable, catalog } = await getActionMetadata({ resource: "metadata", userId: access.userId });
      const states = metadata.states.filter(state => state.entityType === schema.entityType);
      if (!states.some(state => state.status === record.status)) detail.workflow.availability = "unavailable";
      for (const field of detail.fields) if (field.kind === "status" && field.key === "status") {
        field.options = states.map(state => ({ value: state.status, label: state.description }));
      }
      actions = presentActions(schema.entityType, String(record.status), metadata, executable, catalog);
      detail.workflow.actions = actions.map(action => action.public);
    } catch (error) {
      if (!unavailable(error)) throw error;
      detail.workflow.availability = "unavailable";
    }
  }
  return { detail, actions };
}
