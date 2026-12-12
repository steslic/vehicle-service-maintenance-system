import "server-only";
import { createHash } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { validateActionValues, type DetailField, type FormValues, type RecordAction } from "../record-contract";
import type { MaintenanceRecord, MaintenanceScreen } from "../maintenance-contract";
import { maintenanceSchemas, maintenanceOperations, maintenanceKeyFields, readOnlyResources, partLabels, type MaintenanceResource, type MaintenanceOperation } from "./maintenance-bindings";
import { maintenanceLimits } from "./maintenance-limits";
import { ApiError } from "./api-errors";
import { authorizedReadSnapshot } from "./read-authorization";
import { guiText, readGuiCatalog, invalidGui } from "./gui-metadata";
import { permittedProcedures, getActionMetadata, isKnownTransitionAction } from "./metadata";
import { presentActions, type ResolvedAction } from "./workflow-presentation";
import { workflowCommand, type WorkflowActor, type WorkflowCommand } from "./workflow-contract";
import { executeWorkflowAction } from "./workflow-write";
import { parsePagination } from "./pagination";
import { safeCount } from "./read-snapshot";
import { assignedRecordFilter } from "./assigned-records";
import type { AuthorizedReadScope } from "./read-authorization";

function invalid(): never { throw new ApiError(400, "INVALID_WORKFLOW_ACTION", "Check the record and form values."); }
function resourceOf(value: string): MaintenanceResource {
  if (!Object.hasOwn(maintenanceSchemas, value)) throw new ApiError(404, "RECORD_NOT_FOUND", "The resource was not found.");
  return value as MaintenanceResource;
}
function keyValues(resource: MaintenanceResource, key: string) {
  const values = key.split(":");
  if (values.length !== (resource === "estimate-lines" ? 2 : 1) || !/^[1-9][0-9]{0,9}$/.test(values[0]) || Number(values[0]) > 2147483647) invalid();
  if (values.length === 2 && (!/^(?:0|-?[1-9][0-9]{0,9})$/.test(values[1]) || Number(values[1]) < -2147483648 || Number(values[1]) > 2147483647)) invalid();
  return values.map(Number);
}
export function maintenanceKey(resource: string, record: MaintenanceRecord) {
  const schema = maintenanceSchemas[resourceOf(resource)];
  return String(record[Object.keys(schema.columns)[0]]) + (resource === "estimate-lines" ? `:${record.lineNumber}` : "");
}
function readSource(resource: MaintenanceResource) {
  const schema = maintenanceSchemas[resource];
  return schema.table + ("joins" in schema ? ` ${schema.joins}` : "");
}
function projection(resource: MaintenanceResource) {
  return Object.entries(maintenanceSchemas[resource].columns).map(([key, column]) => `${column} AS ${key}`).join(", ");
}
async function readRecord(connection: PoolConnection, resource: MaintenanceResource, key: string, scope: AuthorizedReadScope) {
  if (readOnlyResources.includes(resource)) invalid();
  const schema = maintenanceSchemas[resource];
  const assigned = assignedRecordFilter(resource, scope);
  const [rows] = await connection.execute<RowDataPacket[]>({sql: `SELECT ${projection(resource)} FROM ${readSource(resource)} WHERE ${schema.id} = ?${resource === "estimate-lines" ? " AND LineNumber = ?" : ""}${assigned.clause ? ` AND ${assigned.clause}` : ""} LIMIT 1`, timeout:5000}, [...keyValues(resource, key), ...assigned.values]);
  if (rows.length !== 1) throw new ApiError(404, "RECORD_NOT_FOUND", "The record was not found.");
  return rows[0] as MaintenanceRecord;
}
function financialCorrection(name: string, record: MaintenanceRecord | null) {
  return !!record && (name === "sp_SetAppointmentRegion" || name === "sp_RecordRepairLaborCost" && record.status !== "Cancelled");
}
async function editable(connection: PoolConnection, resource: MaintenanceResource, record: MaintenanceRecord | null) {
  if (!record) return true;
  let status = record.status;
  if (resource === "estimate-lines" || resource === "invoice-lines") {
    const estimate = resource === "estimate-lines";
    const [parents] = await connection.execute<RowDataPacket[]>({sql:`SELECT Status AS status FROM ${estimate ? "RepairEstimate" : "Invoice"} WHERE ${estimate ? "EstimateID" : "InvoiceID"} = ?`, timeout:5000}, [record[estimate ? "estimateId" : "invoiceId"]]);
    status = parents[0]?.status;
  }
  const entity = resource === "estimate-lines" ? "RepairEstimate" : resource === "invoice-lines" ? "Invoice" : maintenanceSchemas[resource].table;
  if (!["ServiceAppointment", "Repair", "RepairEstimate", "Invoice"].includes(entity)) return true;
  const [states] = await connection.execute<RowDataPacket[]>({sql:"SELECT IsTerminal AS terminal, LocksFinancialContent AS locked FROM WorkflowState WHERE EntityType = ? AND Status = ?", timeout:5000}, [entity,status]);
  if (states.length !== 1) return false;
  if (entity === "ServiceAppointment" || entity === "Repair") return states[0].terminal === 0;
  // Date corrections remain permitted on decided headers before finalization.
  // Their finances and all lines remain sealed by the native procedures.
  if (resource === "estimates") return status !== "Finalized";
  if (entity === "RepairEstimate" && ["Approved", "Rejected", "Expired", "Finalized"].includes(String(status))) return false;
  return states[0].locked === 0;
}

/** Reuse the editor's exact permission/lock checks without loading private edit
 * projections merely to decide whether an operational Edit link is available. */
export async function canEditMaintenanceRecord(connection: PoolConnection, resource: MaintenanceResource, record: MaintenanceRecord, actor: WorkflowActor) {
  const allowed = await permittedProcedures(connection, actor.userId);
  const ordinaryEdit = await editable(connection, resource, record);
  return Object.entries(maintenanceOperations).some(([name,operation]) => operation.resource === resource && operation.mode === "edit" && allowed.has(name) && (ordinaryEdit || financialCorrection(name, record)));
}

export async function resolveMaintenance(resourceText: string, key: string | null, actor: WorkflowActor) {
  const resource = resourceOf(resourceText);
  const resolved = await authorizedReadSnapshot(resource, {...actor, resource}, async (connection, scope) => {
    const catalog = await readGuiCatalog(connection);
    const record = key === null ? null : await readRecord(connection, resource, key, scope);
    const allowed = await permittedProcedures(connection, actor.userId);
    const canEdit = await editable(connection, resource, record);
    const operations: { name: MaintenanceOperation; public: RecordAction }[] = [];
    for (const [name, operation] of Object.entries(maintenanceOperations)) {
      if (operation.resource !== resource || (record ? operation.mode === "create" : operation.mode !== "create") || !allowed.has(name) || (!canEdit && !financialCorrection(name,record))) continue;
      const form = catalog.action(name, operation.fields);
      const fields = form.fields.filter(field => !(resource === "estimates" && record && ["Approved","Rejected","Expired"].includes(String(record.status)) && field.key === "totalAmount"))
        .map(field => ({...field, ...(field.kind === "record" ? {optionsPath:"/api/maintenance/options"} : {})}));
      const id = createHash("sha256").update(JSON.stringify([resource, key, name, record, fields])).digest("hex");
      operations.push({name:name as MaintenanceOperation, public:{id,label:form.label,target:"",targetLabel:operation.mode === "delete" ? "Remove line" : record ? "Save changes" : "New record",confirmation:true,fields}});
    }
    const fields: DetailField[] = catalog.entries(`gui_manage_${resource}`).map(row => {
      if (!Object.hasOwn(maintenanceSchemas[resource].columns, row.valueCode)) invalidGui();
      const data = catalog.definition(row);
      if (Object.keys(data).some(key => !["label", "kind"].includes(key)) || !["text","integer","datetime","date","money","boolean","status"].includes(String(data.kind))) invalidGui();
      return {key:row.valueCode,label:guiText(data.label),kind:data.kind as DetailField["kind"]};
    });
    if (fields.length !== Object.keys(maintenanceSchemas[resource].columns).length) invalidGui();
    const title = guiText(catalog.get("gui_manage",resource).title);
    return {screen:{resource,key,record,title,keyFields:maintenanceKeyFields(resource),readOnly:readOnlyResources.includes(resource),fields,actions:operations.map(o=>o.public)} satisfies MaintenanceScreen,operations,allowed};
  });
  let transitions: ResolvedAction[] = [];
  if (resolved.screen.record && ["estimates"].includes(resource)) {
    const {metadata,executable,catalog} = await getActionMetadata({...actor,resource:"metadata"});
    transitions = presentActions("RepairEstimate", String(resolved.screen.record.status), metadata, executable, catalog);
    resolved.screen.actions.push(...transitions.map(action=>action.public));
  }
  return {...resolved,transitions};
}

/** Fixed typed adapters; metadata can never introduce an identifier or argument. */
export function maintenanceCommand(name: MaintenanceOperation, parameters: FormValues, record: MaintenanceRecord | null, actor: WorkflowActor): WorkflowCommand {
  const operation = maintenanceOperations[name];
  const validation = validateActionValues(operation.fields.map(key => maintenanceLimits[key]), parameters);
  if (Object.keys(validation.errors).length) invalid();
  const fields = validation.values;
  const keys: (string | number | null)[] = operation.keys.map(key => record?.[key] ?? invalid());
  const values = [...keys,...operation.fields.map(key => fields[key] ?? null),actor.userId] as (string | number | null)[];
  // Estimate line creation returns the parent ID and line number; updates return the line number.
  const resultId = operation.mode === "create" ? null : Number(record![operation.keys.at(-1)!]);
  return {entityType:maintenanceSchemas[operation.resource].table,procedureName:name,
    sql:`CALL ${name}(${values.map(()=>"?").join(", ")})`,values,resultColumn:operation.result,recordId:resultId,
    signedResult:operation.result === "LineNumber"};
}
export async function executeMaintenance(resource: string, body: unknown, actor: WorkflowActor) {
  if (!body || typeof body !== "object" || Array.isArray(body)) invalid();
  const input = body as Record<string,unknown>;
  if (Object.keys(input).some(key=>!["key","actionId","parameters"].includes(key)) || (input.key !== null && typeof input.key !== "string") || typeof input.actionId !== "string" || !/^[a-f0-9]{64}$/.test(input.actionId)) invalid();
  const resolved = await resolveMaintenance(resource,input.key as string|null,actor);
  const operation = resolved.operations.find(action=>action.public.id===input.actionId);
  const transition = resolved.transitions.find(action=>action.public.id===input.actionId);
  if (!operation && !transition) {
    // A configured transition belonging to another role/delegation is a
    // permission denial, even when this employee can edit the same header.
    if (resource==="estimates" && resolved.screen.record && await isKnownTransitionAction(
      {...actor,resource:"metadata"},"RepairEstimate",String(resolved.screen.record.status),input.actionId)) {
      throw new ApiError(403,"FORBIDDEN","Access denied.");
    }
    const canMutate = Object.entries(maintenanceOperations).some(([name, binding]) => binding.resource === resource
      && (input.key === null ? binding.mode === "create" : binding.mode !== "create") && resolved.allowed.has(name));
    if (!canMutate) throw new ApiError(403,"FORBIDDEN","Access denied.");
    throw new ApiError(409,"WORKFLOW_CONFLICT","The record or available actions changed. Refresh before continuing.");
  }
  const action = operation?.public ?? transition!.public;
  const validation = validateActionValues(action.fields,input.parameters ?? {});
  if (Object.keys(validation.errors).length) invalid();
  if (operation) {
    if (operation.name === "sp_UpdateRepairEstimate" && resolved.screen.record && ["Approved","Rejected","Expired"].includes(String(resolved.screen.record.status))) {
      validation.values.totalAmount = resolved.screen.record.totalAmount;
    }
    const result = await executeWorkflowAction(maintenanceCommand(operation.name,validation.values,resolved.screen.record,actor));
    const key = input.key ?? (resource === "estimate-lines" ? `${validation.values.estimateId}:${validation.values.lineNumber}` : String(result.recordId));
    return {...result,key,deleted:maintenanceOperations[operation.name].mode === "delete"};
  }
  const values = validation.values;
  if (transition!.binding === "decision") values.decision=transition!.public.target;
  const record = resolved.screen.record!;
  const result = await executeWorkflowAction(workflowCommand({entityType:"RepairEstimate",recordId:Number(record.estimateId),procedureName:transition!.procedure,parameters:values},actor));
  return {...result,key:input.key};
}

export async function listMaintenance(resourceText: string, params: URLSearchParams, actor: WorkflowActor) {
  const resource=resourceOf(resourceText), schema=maintenanceSchemas[resource];
  const {page,pageSize,offset}=parsePagination(params);
  const columns: Record<string,string> = schema.columns;
  for (const key of params.keys()) if (!["page","pageSize","q","sort","direction","parentId"].includes(key) || params.getAll(key).length!==1) invalid();
  const q=params.get("q") ?? "", sort=params.get("sort") ?? Object.keys(columns)[0], direction=params.get("direction") ?? "asc";
  if (q.length>100 || !Object.hasOwn(columns,sort) || !["asc","desc"].includes(direction)) invalid();
  const values: (string|number)[]=[];
  const where: string[]=[];
  if (q) { where.push(`CONCAT_WS(' ', ${Object.values(columns).join(", ")}) LIKE ? ESCAPE '!'`);values.push(`%${q.replace(/[!%_]/g,value=>`!${value}`)}%`); }
  if (params.has("parentId")) {
    const column=resource==="estimate-lines" ? "EstimateID" : resource==="invoice-lines" ? "InvoiceID" : null;
    if (!column) invalid();
    const [id]=keyValues("customers",params.get("parentId")!);where.push(`${column} = ?`);values.push(id);
  }
  const tie=maintenanceKeyFields(resource).map(key => `${columns[key]} ASC`).join(", ");
  return authorizedReadSnapshot(resource,{...actor,resource},async (connection,scope)=>{
    const assigned = assignedRecordFilter(resource, scope);
    if (assigned.clause) { where.push(assigned.clause); values.push(...assigned.values); }
    const clause=where.length ? ` WHERE ${where.join(" AND ")}` : "";
    const [counts]=await connection.execute<RowDataPacket[]>({sql:`SELECT COUNT(*) AS total FROM ${readSource(resource)}${clause}`,timeout:5000},values);
    const [records]=await connection.execute<RowDataPacket[]>({sql:`SELECT ${projection(resource)} FROM ${readSource(resource)}${clause} ORDER BY ${columns[sort]} ${direction}, ${tie} LIMIT ? OFFSET ?`,timeout:5000},[...values,pageSize,offset]);
    return {records,total:safeCount(counts[0].total),page,pageSize};
  });
}

/** Authorized editor lookups do not depend on booking delegation. */
export async function maintenanceOptions(params: URLSearchParams, actor: WorkflowActor) {
  const resource=params.get("resource") ?? "";
  if (!["customers","vehicles","technicians","appointments","estimates","invoices","parts","regions"].includes(resource)) invalid();
  const target=resourceOf(resource), schema=maintenanceSchemas[target];
  const {page,pageSize,offset}=parsePagination(params);
  for (const key of params.keys()) if (!["resource","page","pageSize","q"].includes(key) || params.getAll(key).length!==1) invalid();
  const q=params.get("q") ?? "";if(q.length>100) invalid();
  // Lookups project labels only; selecting a technician is permitted to advisors.
  const labelColumns: Record<string,string>={regions:"CONCAT_WS(' · ',RegionCode,RegionName)",customers:"Name",vehicles:"CONCAT_WS(' ',Make,Model,Year)",technicians:"Name",appointments:"CONCAT_WS(' ',AppointmentDateTime,Status)",estimates:"CONCAT_WS(' ',EstimateDate,Status)",invoices:"CONCAT_WS(' ',InvoiceDate,Status)",parts:`CONCAT_WS(' ',${partLabels.number},${partLabels.name})`};
  return authorizedReadSnapshot(target,{...actor,resource:target},async (connection,scope)=>{
    const label=labelColumns[resource];
    const clauses=q ? [`CONCAT_WS(' ',${schema.id},${label}) LIKE ? ESCAPE '!'`] : [];
    const values=q ? [`%${q.replace(/[!%_]/g,value=>`!${value}`)}%`] : [];
    const assigned=assignedRecordFilter(resource,scope);
    if(assigned.clause){clauses.push(assigned.clause);values.push(...assigned.values.map(String));}
    const where=clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const [counts]=await connection.execute<RowDataPacket[]>({sql:`SELECT COUNT(*) AS total FROM ${schema.table}${where}`,timeout:5000},values);
    const [rows]=await connection.execute<RowDataPacket[]>({sql:`SELECT ${schema.id} AS value,CONCAT('#',${schema.id},' · ',${label}) AS label FROM ${schema.table}${where} ORDER BY ${schema.id} ASC LIMIT ? OFFSET ?`,timeout:5000},[...values,pageSize,offset]);
    return {records:rows,total:safeCount(counts[0].total),page,pageSize};
  });
}
