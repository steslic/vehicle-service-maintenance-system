import "server-only";
// Reviewed identifiers and typed parameter order. Catalog data cannot expand these.
// Shared part-label source for pickers, repair details, and the usage grid.
export const partLabels = {name:"Part.PartName",number:"Part.PartNumber"} as const;
export const partsUsagePartJoin = "JOIN Part ON Part.PartID = PartsUsage.PartID";
export const maintenanceSchemas = {
  regions: {table:"Region", id:"RegionID", columns:{regionId:"RegionID",regionCode:"RegionCode",regionName:"RegionName"}},
  "customers": {
    "table": "Customer",
    "id": "CustomerID",
    "columns": {
      "customerId": "CustomerID",
      "name": "Name",
      "phone": "Phone",
      "email": "Email"
    }
  },
  "vehicles": {
    "table": "Vehicle",
    "id": "VehicleID",
    "columns": {
      "vehicleId": "VehicleID",
      "customerId": "CustomerID",
      "vin": "VIN",
      "make": "Make",
      "model": "Model",
      "year": "Year"
    }
  },
  "technicians": {
    "table": "Technician",
    "id": "TechnicianID",
    "columns": {
      "technicianId": "TechnicianID",
      "name": "Name",
      "phone": "Phone",
      "email": "Email",
      "activeStatus": "ActiveStatus"
    }
  },
  "parts": {
    "table": "Part",
    "id": "PartID",
    "columns": {
      "partId": "PartID",
      "partNumber": "PartNumber",
      "partName": "PartName",
      "unitCost": "UnitCost",
      "unitSellingPrice": "UnitSellingPrice",
      "minimumInventoryLevel": "MinimumInventoryLevel",
      "activeStatus": "ActiveStatus",
      "quantityOnHand": "QuantityOnHand"
    }
  },
  "appointments": {
    "table": "ServiceAppointment",
    "id": "AppointmentID",
    "columns": {
      "appointmentId": "AppointmentID",
      "regionId": "RegionID",
      "technicianId": "TechnicianID",
      "appointmentDateTime": "AppointmentDateTime",
      "serviceRequestDescription": "ServiceRequestDescription",
      "estimatedDuration": "EstimatedDuration",
      "status": "Status"
    }
  },
  "repairs": {
    "table": "Repair",
    "id": "RepairID",
    "columns": {
      "repairId": "RepairID",
      "appointmentId": "AppointmentID",
      "repairDateTime": "RepairDateTime",
      "repairType": "RepairType",
      "repairDescription": "RepairDescription",
      "laborHours": "LaborHours",
      "status": "Status"
    }
  },
  "estimates": {
    "table": "RepairEstimate",
    "id": "EstimateID",
    "columns": {
      "estimateId": "EstimateID",
      "appointmentId": "AppointmentID",
      "estimateDate": "EstimateDate",
      "totalAmount": "TotalAmount",
      "status": "Status"
    }
  },
  "invoices": {
    "table": "Invoice",
    "id": "InvoiceID",
    "columns": {
      "invoiceId": "InvoiceID",
      "appointmentId": "AppointmentID",
      "invoiceDate": "InvoiceDate",
      "totalAmount": "TotalAmount",
      "status": "Status"
    }
  },
  "estimate-lines": {
    "table": "EstimateLineItem",
    "id": "EstimateID",
    "columns": {
      "estimateId": "EstimateID",
      "lineNumber": "LineNumber",
      "description": "Description",
      "quantity": "Quantity",
      "unitPrice": "UnitPrice",
      "lineTotal": "LineTotal"
    }
  },
  "invoice-lines": {
    "table": "InvoiceLineItem",
    "id": "InvoiceLineItemID",
    "columns": {
      "invoiceLineItemId": "InvoiceLineItemID",
      "invoiceId": "InvoiceID",
      "description": "Description",
      "quantity": "Quantity",
      "unitPrice": "UnitPrice",
      "lineTotal": "LineTotal"
    }
  },
  "parts-usage": {
    "table": "PartsUsage",
    "id": "PartsUsageID",
    "joins": partsUsagePartJoin,
    "columns": {
      "partsUsageId": "PartsUsage.PartsUsageID",
      "repairId": "PartsUsage.RepairID",
      "partId": "PartsUsage.PartID",
      "partName": partLabels.name,
      "quantityUsed": "PartsUsage.QuantityUsed",
      "unitSellingPriceAtUse": "PartsUsage.UnitSellingPriceAtTimeOfUse",
      "unitCostAtUse": "PartsUsage.UnitCostAtTimeOfUse",
      "usedDateTime": "PartsUsage.RecordedDateTime"
    }
  },
  "service-history": {
    "table": "vw_VehicleServiceHistory",
    "id": "VehicleID",
    "columns": {
      "vehicleId": "VehicleID",
      "vin": "VIN",
      "make": "Make",
      "model": "Model",
      "year": "Year",
      "appointmentId": "AppointmentID",
      "repairId": "RepairID",
      "repairType": "RepairTypeDescription",
      "repairDescription": "RepairDescription",
      "completionDateTime": "CompletionDateTime",
      "partId": "PartID",
      "partName": "PartName",
      "quantityUsed": "QuantityUsed"
    }
  },
  "workload": {
    "table": "vw_TechnicianWorkload",
    "id": "TechnicianID",
    "columns": {
      "technicianId": "TechnicianID",
      "technicianName": "TechnicianName",
      "activeStatus": "ActiveStatus",
      "appointmentId": "AppointmentID",
      "appointmentDateTime": "AppointmentDateTime",
      "status": "AppointmentStatusDescription"
    }
  },
  "accounts": {
    "table": "UserAccount",
    "id": "UserID",
    "columns": {
      "userId": "UserID",
      "username": "Username",
      "name": "Name",
      "roleType": "RoleType",
      "technicianId": "TechnicianID"
    }
  }
} as const;
export const maintenanceOperations = {
  "sp_CreateCustomer": {
    "resource": "customers",
    "mode": "create",
    "fields": [
      "name",
      "phone",
      "email"
    ],
    "keys": [],
    "result": "CustomerID"
  },
  "sp_UpdateCustomer": {
    "resource": "customers",
    "mode": "edit",
    "fields": [
      "name",
      "phone",
      "email"
    ],
    "keys": [
      "customerId"
    ],
    "result": "CustomerID"
  },
  "sp_CreateVehicle": {
    "resource": "vehicles",
    "mode": "create",
    "fields": [
      "customerId",
      "vin",
      "make",
      "model",
      "year"
    ],
    "keys": [],
    "result": "VehicleID"
  },
  "sp_UpdateVehicle": {
    "resource": "vehicles",
    "mode": "edit",
    "fields": [
      "customerId",
      "vin",
      "make",
      "model",
      "year"
    ],
    "keys": [
      "vehicleId"
    ],
    "result": "VehicleID"
  },
  "sp_CreateTechnician": {
    "resource": "technicians",
    "mode": "create",
    "fields": [
      "name",
      "phone",
      "email",
      "activeStatus"
    ],
    "keys": [],
    "result": "TechnicianID"
  },
  "sp_UpdateTechnician": {
    "resource": "technicians",
    "mode": "edit",
    "fields": [
      "name",
      "phone",
      "email",
      "activeStatus"
    ],
    "keys": [
      "technicianId"
    ],
    "result": "TechnicianID"
  },
  "sp_CreatePart": {
    "resource": "parts",
    "mode": "create",
    "fields": [
      "partNumber",
      "partName",
      "unitCost",
      "unitSellingPrice",
      "minimumInventoryLevel",
      "activeStatus",
      "quantityOnHand"
    ],
    "keys": [],
    "result": "PartID"
  },
  "sp_UpdatePart": {
    "resource": "parts",
    "mode": "edit",
    "fields": [
      "partNumber",
      "partName",
      "unitCost",
      "unitSellingPrice",
      "minimumInventoryLevel",
      "activeStatus"
    ],
    "keys": [
      "partId"
    ],
    "result": "PartID"
  },
  "sp_CreateRepair": {
    "resource": "repairs",
    "mode": "create",
    "fields": [
      "appointmentId",
      "repairDateTime",
      "repairType",
      "repairDescription",
      "laborHours"
    ],
    "keys": [],
    "result": "RepairID"
  },
  "sp_UpdateRepair": {
    "resource": "repairs",
    "mode": "edit",
    "fields": [
      "repairDateTime",
      "repairType",
      "repairDescription",
      "laborHours"
    ],
    "keys": [
      "repairId"
    ],
    "result": "RepairID"
  },
  "sp_CreateRepairEstimate": {
    "resource": "estimates",
    "mode": "create",
    "fields": [
      "appointmentId",
      "estimateDate",
      "totalAmount"
    ],
    "keys": [],
    "result": "EstimateID"
  },
  "sp_UpdateRepairEstimate": {
    "resource": "estimates",
    "mode": "edit",
    "fields": [
      "estimateDate",
      "totalAmount"
    ],
    "keys": [
      "estimateId"
    ],
    "result": "EstimateID"
  },
  "sp_CreateInvoice": {
    "resource": "invoices",
    "mode": "create",
    "fields": [
      "appointmentId",
      "invoiceDate",
      "totalAmount"
    ],
    "keys": [],
    "result": "InvoiceID"
  },
  "sp_UpdateInvoice": {
    "resource": "invoices",
    "mode": "edit",
    "fields": [
      "invoiceDate",
      "totalAmount"
    ],
    "keys": [
      "invoiceId"
    ],
    "result": "InvoiceID"
  },
  "sp_CreateEstimateLineItem": {
    "resource": "estimate-lines",
    "mode": "create",
    "fields": [
      "estimateId",
      "lineNumber",
      "description",
      "quantity",
      "unitPrice"
    ],
    "keys": [],
    "result": "EstimateID"
  },
  "sp_UpdateEstimateLineItem": {
    "resource": "estimate-lines",
    "mode": "edit",
    "fields": [
      "description",
      "quantity",
      "unitPrice"
    ],
    "keys": [
      "estimateId",
      "lineNumber"
    ],
    "result": "LineNumber"
  },
  "sp_CreateInvoiceLineItem": {
    "resource": "invoice-lines",
    "mode": "create",
    "fields": [
      "invoiceId",
      "description",
      "quantity",
      "unitPrice"
    ],
    "keys": [],
    "result": "InvoiceLineItemID"
  },
  "sp_UpdateInvoiceLineItem": {
    "resource": "invoice-lines",
    "mode": "edit",
    "fields": [
      "description",
      "quantity",
      "unitPrice"
    ],
    "keys": [
      "invoiceLineItemId"
    ],
    "result": "InvoiceLineItemID"
  },
  "sp_UpdateServiceAppointment": {
    "resource": "appointments",
    "mode": "edit",
    "fields": [
      "technicianId",
      "appointmentDateTime",
      "serviceRequestDescription",
      "estimatedDuration"
    ],
    "keys": [
      "appointmentId"
    ],
    "result": "AppointmentID"
  },
  "sp_AdjustPartInventory": {
    "resource": "parts",
    "mode": "edit",
    "fields": [
      "quantityOnHand",
      "reason"
    ],
    "keys": [
      "partId"
    ],
    "result": "PartID"
  },
  "sp_DeleteEstimateLineItem": {
    "resource": "estimate-lines",
    "mode": "delete",
    "fields": [],
    "keys": [
      "estimateId",
      "lineNumber"
    ],
    "result": "LineNumber"
  },
  "sp_DeleteInvoiceLineItem": {
    "resource": "invoice-lines",
    "mode": "delete",
    "fields": [],
    "keys": [
      "invoiceLineItemId"
    ],
    "result": "InvoiceLineItemID"
  },
  sp_SetAppointmentRegion: {resource:"appointments", mode:"edit", fields:["regionId","reason"], keys:["appointmentId"],result:"AppointmentID"},
  sp_RecordRepairLaborCost: {resource:"repairs", mode:"edit", fields:["actualLaborCost","reason"], keys:["repairId"],result:"RepairID"},
} as const;
export type MaintenanceResource = keyof typeof maintenanceSchemas;
export type MaintenanceOperation = keyof typeof maintenanceOperations;

/** Additional read-only projections share the metadata-authored grid. */
export const readOnlyResources: readonly MaintenanceResource[] = ["parts-usage", "service-history", "workload", "accounts", "regions"];
export function maintenanceKeyFields(resource: MaintenanceResource): string[] {
  if (resource === "estimate-lines") return ["estimateId", "lineNumber"];
  if (resource === "service-history") return ["vehicleId", "repairId", "partId"];
  if (resource === "workload") return ["technicianId", "appointmentId"];
  return [Object.keys(maintenanceSchemas[resource].columns)[0]];
}
