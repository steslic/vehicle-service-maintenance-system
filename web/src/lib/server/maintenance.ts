import "server-only";
import { createHash } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { validateActionValues, type DetailField, type FormValues, type RecordAction } from "../record-contract";
import type { MaintenanceRecord, MaintenanceScreen } from "../maintenance-contract";
import { maintenanceSchemas, maintenanceOperations, type MaintenanceResource, type MaintenanceOperation } from "./maintenance-bindings";
import { maintenanceLimits } from "./maintenance-limits";
import { ApiError } from "./api-errors";
import { authorizedReadSnapshot } from "./read-authorization";
import { guiText, readGuiCatalog, invalidGui } from "./gui-metadata";
import { nativeExecutableProcedures, getActionMetadata } from "./metadata";
import { presentActions, type ResolvedAction } from "./workflow-presentation";
import { workflowCommand, type WorkflowActor, type WorkflowCommand } from "./workflow-contract";
import { executeWorkflowAction } from "./workflow-write";
import { parsePagination } from "./pagination";
import { safeCount } from "./read-snapshot";

function invalid(): never { throw new ApiError(400, "INVALID_WORKFLOW_ACTION", "Check the record and form values."); }
function resourceOf(value: string): MaintenanceResource {
  if (!Object.hasOwn(maintenanceSchemas, value)) throw new ApiError(404, "RECORD_NOT_FOUND", "The resource was not found.");
  return value as MaintenanceResource;
}
function readScope(resource: MaintenanceResource) { return resource === "technicians" ? "catalog-maintenance" : "maintenance"; }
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
function projection(resource: MaintenanceResource) {
  return Object.entries(maintenanceSchemas[resource].columns).map(([key, column]) => `${column} AS ${key}`).join(", ");
}
async function readRecord(connection: PoolConnection, resource: MaintenanceResource, key: string) {
  const schema = maintenanceSchemas[resource];
  const [rows] = await connection.execute<RowDataPacket[]>({sql: `SELECT ${projection(resource)} FROM ${schema.table} WHERE ${schema.id} = ?${resource === "estimate-lines" ? " AND LineNumber = ?" : ""} LIMIT 1`, timeout:5000}, keyValues(resource, key));
  if (rows.length !== 1) throw new ApiError(404, "RECORD_NOT_FOUND", "The record was not found.");
  return rows[0] as MaintenanceRecord;
}
async function permitted(connection: PoolConnection, actor: WorkflowActor) {
  const executable = await nativeExecutableProcedures(connection);
  const [rows] = await connection.execute<RowDataPacket[]>({sql: `SELECT p.ProcedureName AS name FROM RoleProcedurePermission p
    JOIN UserAccount u ON u.RoleType=p.RoleType AND u.UserID=?
    JOIN PrincipalDelegation d ON d.SessionAccount=USER() AND d.UserID=u.UserID AND d.ProcedureName=p.ProcedureName`, timeout:5000}, [actor.userId]);
  return new Set(rows.map(row => String(row.name)).filter(name => executable.has(name.toLowerCase())));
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
  // Decided estimates have an additional native immutability boundary, independent of metadata.
  if (entity === "RepairEstimate" && ["Approved", "Rejected", "Expired", "Finalized"].includes(String(status))) return false;
  return states[0].locked === 0;
}
export async function resolveMaintenance(resourceText: string, key: string | null, actor: WorkflowActor) {
  const resource = resourceOf(resourceText), scope = readScope(resource);
  const resolved = await authorizedReadSnapshot(scope, {...actor, resource:scope}, async connection => {
    const catalog = await readGuiCatalog(connection);
    const record = key === null ? null : await readRecord(connection, resource, key);
    const allowed = await permitted(connection, actor);
    const canEdit = await editable(connection, resource, record);
    const operations: { name: MaintenanceOperation; public: RecordAction }[] = [];
    for (const [name, operation] of Object.entries(maintenanceOperations)) {
      if (operation.resource !== resource || operation.mode !== (record ? "edit" : "create") || !allowed.has(name) || !canEdit) continue;
      const form = catalog.action(name, operation.fields);
      const fields = form.fields.map(field => ({...field, ...(field.kind === "record" ? {optionsPath:"/api/maintenance/options"} : {})}));
      const id = createHash("sha256").update(JSON.stringify([resource, key, name, record, fields])).digest("hex");
      operations.push({name:name as MaintenanceOperation, public:{id,label:form.label,target:"",targetLabel:record ? "Save changes" : "New record",confirmation:true,fields}});
    }
    const fields: DetailField[] = catalog.entries(`gui_manage_${resource}`).map(row => {
      if (!Object.hasOwn(maintenanceSchemas[resource].columns, row.valueCode)) invalidGui();
      const data = catalog.definition(row);
      if (Object.keys(data).some(key => !["label", "kind"].includes(key)) || !["text","integer","datetime","date","money","boolean","status"].includes(String(data.kind))) invalidGui();
      return {key:row.valueCode,label:guiText(data.label),kind:data.kind as DetailField["kind"]};
    });
    if (fields.length !== Object.keys(maintenanceSchemas[resource].columns).length) invalidGui();
    const title = guiText(catalog.get("gui_manage",resource).title);
    return {screen:{resource,key,record,title,keyFields:[Object.keys(maintenanceSchemas[resource].columns)[0],...(resource === "estimate-lines" ? ["lineNumber"] : [])],fields,actions:operations.map(o=>o.public)} satisfies MaintenanceScreen,operations};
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
  if (!operation && !transition) throw new ApiError(409,"WORKFLOW_CONFLICT","The record or available actions changed. Refresh before continuing.");
  const action = operation?.public ?? transition!.public;
  const validation = validateActionValues(action.fields,input.parameters ?? {});
  if (Object.keys(validation.errors).length) invalid();
  if (operation) {
    const result = await executeWorkflowAction(maintenanceCommand(operation.name,validation.values,resolved.screen.record,actor));
    const key = input.key ?? (resource === "estimate-lines" ? `${validation.values.estimateId}:${validation.values.lineNumber}` : String(result.recordId));
    return {...result,key};
  }
  const values = validation.values;
  if (transition!.binding === "decision") values.decision=transition!.public.target;
  const record = resolved.screen.record!;
  const result = await executeWorkflowAction(workflowCommand({entityType:"RepairEstimate",recordId:Number(record.estimateId),procedureName:transition!.procedure,parameters:values},actor));
  return {...result,key:input.key};
}

export async function listMaintenance(resourceText: string, params: URLSearchParams, actor: WorkflowActor) {
  const resource=resourceOf(resourceText), schema=maintenanceSchemas[resource], scope=readScope(resource);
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
  const clause=where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const tie=resource==="estimate-lines" ? ", LineNumber ASC" : "";
  return authorizedReadSnapshot(scope,{...actor,resource:scope},async connection=>{
    const [counts]=await connection.execute<RowDataPacket[]>({sql:`SELECT COUNT(*) AS total FROM ${schema.table}${clause}`,timeout:5000},values);
    const [records]=await connection.execute<RowDataPacket[]>({sql:`SELECT ${projection(resource)} FROM ${schema.table}${clause} ORDER BY ${columns[sort]} ${direction}, ${schema.id} ASC${tie} LIMIT ? OFFSET ?`,timeout:5000},[...values,pageSize,offset]);
    return {records,total:safeCount(counts[0].total),page,pageSize};
  });
}

/** Authorized editor lookups do not depend on booking delegation. */
export async function maintenanceOptions(params: URLSearchParams, actor: WorkflowActor) {
  const resource=params.get("resource") ?? "";
  if (!["customers","vehicles","technicians","appointments","estimates","invoices","parts"].includes(resource)) invalid();
  const target=resourceOf(resource), schema=maintenanceSchemas[target];
  const {page,pageSize,offset}=parsePagination(params);
  for (const key of params.keys()) if (!["resource","page","pageSize","q"].includes(key) || params.getAll(key).length!==1) invalid();
  const q=params.get("q") ?? "";if(q.length>100) invalid();
  // Lookups project labels only; selecting a technician is permitted to advisors.
  const labelColumns: Record<string,string>={customers:"Name",vehicles:"CONCAT_WS(' ',Make,Model,Year)",technicians:"Name",appointments:"CONCAT_WS(' ',AppointmentDateTime,Status)",estimates:"CONCAT_WS(' ',EstimateDate,Status)",invoices:"CONCAT_WS(' ',InvoiceDate,Status)",parts:"CONCAT_WS(' ',PartNumber,PartName)"};
  return authorizedReadSnapshot("maintenance",{...actor,resource:"maintenance"},async connection=>{
    const label=labelColumns[resource], where=q ? ` WHERE CONCAT_WS(' ',${schema.id},${label}) LIKE ? ESCAPE '!'` : "";
    const values=q ? [`%${q.replace(/[!%_]/g,value=>`!${value}`)}%`] : [];
    const [counts]=await connection.execute<RowDataPacket[]>({sql:`SELECT COUNT(*) AS total FROM ${schema.table}${where}`,timeout:5000},values);
    const [rows]=await connection.execute<RowDataPacket[]>({sql:`SELECT ${schema.id} AS value,CONCAT('#',${schema.id},' · ',${label}) AS label FROM ${schema.table}${where} ORDER BY ${schema.id} ASC LIMIT ? OFFSET ?`,timeout:5000},[...values,pageSize,offset]);
    return {records:rows,total:safeCount(counts[0].total),page,pageSize};
  });
}
