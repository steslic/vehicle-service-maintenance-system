import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { auditedOperations, rejectionLabels, reviewedRejection } from "../src/lib/audit-rejections";
import { recordedReasonRules, rejectedSummaryProjection } from "../src/lib/server/audit-rejections";

const procedures = readFileSync(new URL("../../sql/04_procedures.sql", import.meta.url), "utf8");
const triggers = readFileSync(new URL("../../sql/05_triggers_roles.sql", import.meta.url), "utf8");
const signalMessages = new Set([...(procedures + triggers).matchAll(/MESSAGE_TEXT\s*=\s*'((?:''|[^'])*)'/g)].map(match => match[1].replaceAll("''", "'")));
describe("recorded rejection display boundary", () => {
  it("matches only the existing fixed procedure/entity pairs passed by business handlers", () => {
    const calls = [...procedures.matchAll(/CALL sp_(?:TryRecordRejectedDiagnostic|RecordRejectedDiagnostic|RecordRejectedAttempt)\([^,]+,\s*'(sp_\w+)',\s*'(\w+)'/g)];
    expect(calls.length).toBe(34);
    expect(Object.keys(auditedOperations).sort()).toEqual(calls.map(call => call[1]).sort());
    for (const call of calls) expect(auditedOperations[call[1] as keyof typeof auditedOperations][0]).toBe(call[2]);
    // Reserved fields are merged last; rejected request keys cannot override them.
    expect(procedures).toContain("JSON_MERGE_PATCH(COALESCE(p_Request, JSON_OBJECT()),\n                JSON_OBJECT('Procedure', p_Procedure, 'Error', p_Error, 'RequestedUserID', p_RequestedUserID))");
  });
  it("uses exact existing SIGNAL literals and fixed public explanations for the reviewed reasons", () => {
    for (const rule of recordedReasonRules) {
      expect(signalMessages.has(rule.message), `${rule.operation}: ${rule.message}`).toBe(true);
      const entity = auditedOperations[rule.operation][0];
      expect(rejectionLabels(entity, { operation: rule.operation, reason: rule.code }).reason).not.toBeNull();
    }
  });
  it.each([undefined, null, "sp_ResolveActor", "sp_ListAuditTrail", "sp_completerepair", "sp_CompleteRepair SQL private", "__proto__", { Procedure: "sp_CompleteRepair" }, ["sp_CompleteRepair"]])("does not publish an unrecognized operation %j", operation => {
    expect(reviewedRejection("Repair", operation, "INSUFFICIENT_STOCK")).toEqual({ operation: null, reason: null });
  });
  it("checks entity and reason association, never inferring an operation from the entity", () => {
    expect(reviewedRejection("Invoice", "sp_CompleteRepair", "INSUFFICIENT_STOCK")).toEqual({ operation: null, reason: null });
    expect(reviewedRejection("Repair", "sp_CompleteRepair", "SCHEDULING_CONFLICT")).toEqual({ operation: "sp_CompleteRepair", reason: null });
    expect(rejectionLabels("Repair", { operation: "sp_CompleteRepair", reason: "private duplicate value" })).toEqual({ operation: "Complete repair", reason: null });
  });
  it("selects only constant allowlisted codes and typed exact matches, never raw diagnostics or request objects", () => {
    const sql = rejectedSummaryProjection();
    expect(sql).toContain("JSON_TYPE(JSON_EXTRACT(a.NewValue, '$.Procedure')) = 'STRING'");
    expect(sql).toContain("JSON_TYPE(JSON_EXTRACT(a.NewValue, '$.Error')) = 'STRING'");
    expect(sql).toContain("BINARY a.AffectedEntity"); expect(sql).toContain("THEN 'INSUFFICIENT_STOCK'");
    expect(sql).not.toMatch(/ErrorMessage|ApplicationErrorID|SELECT \*|SessionAccount|RequestedUserID/);
  });
});
