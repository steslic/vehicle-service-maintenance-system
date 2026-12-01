import "server-only";

type HistorySource = {
  table: string;
  keys: readonly string[];
  fields: readonly string[];
};

// Schema identifiers and privacy projections, never workflow/role permissions.
// Only these fixed identifiers may appear in generated history SQL. Contacts,
// VINs, financial amounts, free prose, and identity/security policy are omitted.
export const historySources = {
  Customer: { table: "CustomerHistory", keys: ["CustomerID"], fields: ["CustomerID"] },
  Vehicle: { table: "VehicleHistory", keys: ["VehicleID"], fields: ["VehicleID", "Make", "Model", "Year"] },
  Technician: { table: "TechnicianHistory", keys: ["TechnicianID"], fields: ["TechnicianID", "ActiveStatus"] },
  Part: { table: "PartHistory", keys: ["PartID"], fields: ["PartID", "QuantityOnHand", "MinimumInventoryLevel", "ActiveStatus"] },
  ServiceAppointment: {
    table: "ServiceAppointmentHistory", keys: ["AppointmentID"],
    fields: ["AppointmentID", "VehicleID", "TechnicianID", "AppointmentDateTime", "Status", "EstimatedDuration", "CancellationDate"],
  },
  Repair: {
    table: "RepairHistory", keys: ["RepairID"],
    fields: ["RepairID", "AppointmentID", "RepairDateTime", "RepairType", "LaborHours", "Status", "CompletionDateTime"],
  },
  RepairEstimate: {
    table: "RepairEstimateHistory", keys: ["EstimateID"],
    fields: ["EstimateID", "AppointmentID", "EstimateDate", "Status", "ApprovalDateTime"],
  },
  EstimateLineItem: { table: "EstimateLineItemHistory", keys: ["EstimateID", "LineNumber"], fields: ["EstimateID", "LineNumber", "Quantity"] },
  Invoice: {
    table: "InvoiceHistory", keys: ["InvoiceID"],
    fields: ["InvoiceID", "AppointmentID", "InvoiceDate", "Status", "FinalizationDateTime"],
  },
  InvoiceLineItem: { table: "InvoiceLineItemHistory", keys: ["InvoiceLineItemID"], fields: ["InvoiceLineItemID", "InvoiceID", "Quantity"] },
  PartsUsage: { table: "PartsUsageHistory", keys: ["PartsUsageID"], fields: ["PartsUsageID", "RepairID", "PartID", "QuantityUsed", "RecordedDateTime"] },
} as const satisfies Record<string, HistorySource>;

export type HistoryEntity = keyof typeof historySources;
