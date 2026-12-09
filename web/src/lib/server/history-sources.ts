import "server-only";
import { historyKeys } from "../audit-contract";

type HistorySource = {
  table: string;
  keys: readonly string[];
  fields: readonly string[];
};

// Schema identifiers and privacy projections, never workflow/role permissions.
// Only these fixed identifiers may appear in generated history SQL. Contacts,
// VINs, customer prices, free prose, and identity/security policy are omitted.
// Manager-only history also exposes recorded internal expense and service geography.
export const historySources = {
  Customer: { table: "CustomerHistory", keys: historyKeys.Customer, fields: ["CustomerID"] },
  Vehicle: { table: "VehicleHistory", keys: historyKeys.Vehicle, fields: ["VehicleID", "Make", "Model", "Year"] },
  Technician: { table: "TechnicianHistory", keys: historyKeys.Technician, fields: ["TechnicianID", "ActiveStatus"] },
  Part: { table: "PartHistory", keys: historyKeys.Part, fields: ["PartID", "QuantityOnHand", "MinimumInventoryLevel", "ActiveStatus"] },
  ServiceAppointment: {
    table: "ServiceAppointmentHistory", keys: historyKeys.ServiceAppointment,
    fields: ["AppointmentID", "VehicleID", "TechnicianID", "AppointmentDateTime", "Status", "EstimatedDuration", "CancellationDate", "RegionID"],
  },
  Repair: {
    table: "RepairHistory", keys: historyKeys.Repair,
    fields: ["RepairID", "AppointmentID", "RepairDateTime", "RepairType", "LaborHours", "ActualLaborCost", "Status", "CompletionDateTime"],
  },
  RepairEstimate: {
    table: "RepairEstimateHistory", keys: historyKeys.RepairEstimate,
    fields: ["EstimateID", "AppointmentID", "EstimateDate", "Status", "ApprovalDateTime"],
  },
  EstimateLineItem: { table: "EstimateLineItemHistory", keys: historyKeys.EstimateLineItem, fields: ["EstimateID", "LineNumber", "Quantity"] },
  Invoice: {
    table: "InvoiceHistory", keys: historyKeys.Invoice,
    fields: ["InvoiceID", "AppointmentID", "InvoiceDate", "Status", "FinalizationDateTime"],
  },
  InvoiceLineItem: { table: "InvoiceLineItemHistory", keys: historyKeys.InvoiceLineItem, fields: ["InvoiceLineItemID", "InvoiceID", "Quantity"] },
  PartsUsage: { table: "PartsUsageHistory", keys: historyKeys.PartsUsage, fields: ["PartsUsageID", "RepairID", "PartID", "QuantityUsed", "RecordedDateTime"] },
} as const satisfies Record<string, HistorySource>;

export type HistoryEntity = keyof typeof historySources;
