import type { FilterView } from "../../src/lib/filter-contract";
import { buildFilterMetadata } from "../../src/lib/server/filter-metadata";

export function fixtureFilterMetadata(view: FilterView) {
  return buildFilterMetadata(view, {
    audit_entity: [{ value: "Repair", label: "Repair" }, { value: "Invoice", label: "Invoice" }],
    audit_action: [{ value: "Update", label: "Update" }, { value: "Rejected", label: "Rejected" }],
    appointment_status: [{ value: "Scheduled", label: "Scheduled" }, { value: "Checked In", label: "Checked In" }],
    repair_status: [{ value: "Open", label: "Open" }, { value: "Completed", label: "Completed" }],
    invoice_status: [{ value: "Draft", label: "Draft" }, { value: "Finalized", label: "Finalized" }],
  });
}
