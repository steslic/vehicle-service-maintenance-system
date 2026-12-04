import { fixtureGuiCatalog } from "./support/gui-fixtures";
import { describe, expect, it } from "vitest";
import { validateActionValues } from "../src/lib/record-contract";
import { presentActions } from "../src/lib/server/workflow-presentation";
import type { WorkflowMetadata } from "../src/lib/server/metadata";
import { recordLocation } from "../src/lib/server/record-schema";

const state = (status: string, terminal = false) => ({ entityType: "Repair", status, indicatorName: "repair_status", description: `Catalog label: ${status}`, displayOrder: 1, isInitial: false, isTerminal: terminal, locksFinancialContent: false });
const transition = (procedureName = "sp_OverrideRepairCompletion") => ({ entityType: "Repair", fromStatus: "In Progress", toStatus: "Completed", procedureName, requiresReason: true, description: "Internal procedure label" });
const metadata = (): WorkflowMetadata => ({ states: [state("In Progress"), state("Completed", true)], transitions: [transition()], indicatorValues: [] });
const grants = new Set(["sp_overriderepaircompletion", "sp_completerepair", "sp_setrepairstatus"]);

describe("metadata-driven action presentation", () => {
  it("uses live state labels/reason flags and publishes opaque actions without SQL identifiers", () => {
    const action = presentActions("Repair", "In Progress", metadata(), grants, fixtureGuiCatalog())[0];
    expect(action.public.targetLabel).toBe("Catalog label: Completed");
    expect(action.public.fields).toEqual([{ key: "reason", label: "Override reason", kind: "text", required: true, maxLength: 500 }]);
    expect(action.public.confirmation).toBe(true);
    expect(action.public.id).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(action.public)).not.toContain("sp_");
    expect(presentActions("Repair", "In Progress", metadata(), grants, fixtureGuiCatalog())[0].public.id).toBe(action.public.id);
  });
  it("intersects live transitions with supported adapters, current state and native EXECUTE", () => {
    const data = metadata(); data.transitions.push(transition("sp_UnknownProcedure"));
    expect(presentActions("Repair", "In Progress", data, new Set(), fixtureGuiCatalog())).toEqual([]);
    expect(presentActions("Invoice", "In Progress", data, grants, fixtureGuiCatalog())).toEqual([]);
    expect(presentActions("Repair", "Open", data, grants, fixtureGuiCatalog())).toEqual([]);
    expect(presentActions("Repair", "In Progress", data, grants, fixtureGuiCatalog())).toHaveLength(1);
  });
  it("keeps normal completion and manager override distinct even with the same destination", () => {
    const data = metadata(); data.transitions.push({ ...transition("sp_CompleteRepair"), requiresReason: false });
    const actions = presentActions("Repair", "In Progress", data, grants, fixtureGuiCatalog());
    expect(new Set(actions.map(action => action.public.id)).size).toBe(2);
    expect(actions[1].public.fields[0].kind).toBe("parts");
  });
  it("does not offer an adapter on a different entity even if metadata references it", () => {
    const data = metadata();
    data.states = data.states.map(state => ({ ...state, entityType: "ServiceAppointment" }));
    data.transitions = data.transitions.map(transition => ({ ...transition, entityType: "ServiceAppointment" }));
    expect(presentActions("ServiceAppointment", "In Progress", data, grants, fixtureGuiCatalog())).toEqual([]);
  });
  it("suppresses terminal, missing-target and unsupported required-reason operations", () => {
    const data = metadata(); data.states[0].isTerminal = true;
    expect(presentActions("Repair", "In Progress", data, grants, fixtureGuiCatalog())).toEqual([]);
    data.states[0].isTerminal = false; data.states.pop();
    expect(presentActions("Repair", "In Progress", data, grants, fixtureGuiCatalog())).toEqual([]);
    data.states.push(state("Completed", true)); data.transitions = [transition("sp_SetRepairStatus")];
    expect(presentActions("Repair", "In Progress", data, grants, fixtureGuiCatalog())).toEqual([]);
  });
});

describe("shared form validation", () => {
  const reason = [{ key: "reason", label: "Reason", kind: "text", required: true, maxLength: 500 }] as const;
  const parts = fixtureGuiCatalog().action("sp_CompleteRepair", ["parts"]).fields;
  it("refuses incomplete constraints instead of inventing validation defaults", () => {
    expect(validateActionValues([{key:"reason",label:"Reason",kind:"text",required:true}],{reason:"Example"}).errors.form).toContain("metadata is unavailable");
    expect(validateActionValues([{key:"parts",label:"Parts",kind:"parts",required:false,maxItems:100}],{}).errors.form).toContain("metadata is unavailable");
  });
  it("validates required reasons and maximum lengths", () => {
    for (const value of ["", "  ", "a".repeat(501), 1, null]) expect(validateActionValues(reason, { reason: value }).errors.reason).toBeTruthy();
    expect(validateActionValues(reason, { reason: " Verified repair " })).toEqual({ values: { reason: "Verified repair" }, errors: {} });
  });
  it("rejects forged actor, procedure and target parameters", () => {
    for (const key of ["procedureName", "actorId", "status", "technicianId", "__proto__"]) {
      const input = JSON.parse(`{"reason":"Approved","${key}":1}`);
      expect(validateActionValues(reason, input).errors.form).toBeTruthy();
    }
  });
  it("normalizes part rows to bounded positive integers without changing stock", () => {
    expect(validateActionValues(parts, { parts: [{ partId: "2", qty: "3" }] })).toEqual({ values: { parts: [{ partId: 2, qty: 3 }] }, errors: {} });
    expect(validateActionValues(parts, {}).values).toEqual({ parts: [] });
    for (const qty of [0, -1, 1.5, true, "1e2", 2147483648]) expect(validateActionValues(parts, { parts: [{ partId: 1, qty }] }).errors["parts.0.qty"]).toBeTruthy();
    expect(validateActionValues(parts, { parts: Array(101).fill({ partId: 1, qty: 1 }) }).errors.parts).toBeTruthy();
  });
  it.each(["0", "-1", "01", "1e2", "2147483648", "1 OR 1=1"])("rejects invalid detail IDs %s", id => {
    expect(() => recordLocation("appointments", id)).toThrow();
  });
  it("uses an explicit resource allowlist", () => {
    expect(recordLocation("appointments", "1")).toEqual({ resource: "appointments", recordId: 1 });
    expect(() => recordLocation("UserAccount", "1")).toThrow();
  });
});
