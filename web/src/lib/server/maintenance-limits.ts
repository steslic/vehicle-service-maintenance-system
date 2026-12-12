import "server-only";
import type { InputField } from "../record-contract";
/** Typed adapter bounds; the catalog can tighten presentation but cannot widen SQL inputs. */
export const maintenanceLimits: Record<string, InputField> = {
  regionId: {key:"regionId",label:"Service region",kind:"record",required:true,reference:"regions",min:0,max:2147483647},
  actualLaborCost: {key:"actualLaborCost",label:"Approved internal labor cost",kind:"decimal",required:false,min:0,max:99999999.99},
  "name": {
    "key": "name",
    "label": "Name",
    "kind": "text",
    "required": true,
    "maxLength": 100
  },
  "phone": {
    "key": "phone",
    "label": "Phone",
    "kind": "text",
    "required": false,
    "maxLength": 25
  },
  "email": {
    "key": "email",
    "label": "Email",
    "kind": "text",
    "required": false,
    "maxLength": 100
  },
  "customerId": {
    "key": "customerId",
    "label": "Customer id",
    "kind": "record",
    "required": true,
    "reference": "customers",
    "min": 1,
    "max": 2147483647
  },
  "vin": {
    "key": "vin",
    "label": "VIN",
    "kind": "text",
    "required": true,
    "maxLength": 17
  },
  "make": {
    "key": "make",
    "label": "Make",
    "kind": "text",
    "required": true,
    "maxLength": 50
  },
  "model": {
    "key": "model",
    "label": "Model",
    "kind": "text",
    "required": true,
    "maxLength": 50
  },
  "year": {
    "key": "year",
    "label": "Year",
    "kind": "integer",
    "required": true,
    "min": 1886,
    "max": 32767
  },
  "activeStatus": {
    "key": "activeStatus",
    "label": "Active (0 or 1)",
    "kind": "integer",
    "required": true,
    "min": 0,
    "max": 1
  },
  "partNumber": {
    "key": "partNumber",
    "label": "Part number",
    "kind": "text",
    "required": true,
    "maxLength": 50
  },
  "partName": {
    "key": "partName",
    "label": "Part name",
    "kind": "text",
    "required": true,
    "maxLength": 100
  },
  "unitCost": {
    "key": "unitCost",
    "label": "Unit cost",
    "kind": "decimal",
    "required": true,
    "min": 0,
    "max": 99999999.99
  },
  "unitSellingPrice": {
    "key": "unitSellingPrice",
    "label": "Selling price",
    "kind": "decimal",
    "required": true,
    "min": 0,
    "max": 99999999.99
  },
  "minimumInventoryLevel": {
    "key": "minimumInventoryLevel",
    "label": "Minimum inventory",
    "kind": "integer",
    "required": true,
    "min": 0,
    "max": 2147483647
  },
  "quantityOnHand": {
    "key": "quantityOnHand",
    "label": "Quantity on hand",
    "kind": "integer",
    "required": true,
    "min": 0,
    "max": 2147483647
  },
  "technicianId": {
    "key": "technicianId",
    "label": "Technician id",
    "kind": "record",
    "required": true,
    "reference": "technicians",
    "min": 1,
    "max": 2147483647
  },
  "appointmentDateTime": {
    "key": "appointmentDateTime",
    "label": "Appointment date time (UTC)",
    "kind": "datetime",
    "required": true,
    "future": true
  },
  "serviceRequestDescription": {
    "key": "serviceRequestDescription",
    "label": "Service request description",
    "kind": "text",
    "required": true,
    "maxLength": 500
  },
  "estimatedDuration": {
    "key": "estimatedDuration",
    "label": "Estimated duration",
    "kind": "integer",
    "required": true,
    "min": 1,
    "max": 1440
  },
  "appointmentId": {
    "key": "appointmentId",
    "label": "Appointment id",
    "kind": "record",
    "required": true,
    "reference": "appointments",
    "min": 1,
    "max": 2147483647
  },
  "repairDateTime": {
    "key": "repairDateTime",
    "label": "Repair date time (UTC)",
    "kind": "datetime",
    "required": true,
    "future": false
  },
  "repairType": {
    "key": "repairType",
    "label": "Repair type",
    "kind": "text",
    "required": true,
    "maxLength": 100
  },
  "repairDescription": {
    "key": "repairDescription",
    "label": "Repair description",
    "kind": "text",
    "required": true,
    "maxLength": 500
  },
  "laborHours": {
    "key": "laborHours",
    "label": "Labor hours",
    "kind": "decimal",
    "required": false,
    "min": 0,
    "max": 999.99
  },
  "estimateDate": {
    "key": "estimateDate",
    "label": "Estimate date",
    "kind": "date",
    "required": true
  },
  "totalAmount": {
    "key": "totalAmount",
    "label": "Total amount",
    "kind": "decimal",
    "required": true,
    "min": 0,
    "max": 99999999.99
  },
  "invoiceDate": {
    "key": "invoiceDate",
    "label": "Invoice date",
    "kind": "date",
    "required": true
  },
  "estimateId": {
    "key": "estimateId",
    "label": "Estimate id",
    "kind": "record",
    "required": true,
    "reference": "estimates",
    "min": 1,
    "max": 2147483647
  },
  "lineNumber": {
    "key": "lineNumber",
    "label": "Line number",
    "kind": "integer",
    "required": true,
    "min": -2147483648,
    "max": 2147483647
  },
  "description": {
    "key": "description",
    "label": "Description",
    "kind": "text",
    "required": true,
    "maxLength": 500
  },
  "quantity": {
    "key": "quantity",
    "label": "Quantity",
    "kind": "integer",
    "required": true,
    "min": 1,
    "max": 2147483647
  },
  "unitPrice": {
    "key": "unitPrice",
    "label": "Unit price",
    "kind": "decimal",
    "required": true,
    "min": 0,
    "max": 99999999.99
  },
  "invoiceId": {
    "key": "invoiceId",
    "label": "Invoice id",
    "kind": "record",
    "required": true,
    "reference": "invoices",
    "min": 1,
    "max": 2147483647
  },
  "reason": {
    "key": "reason",
    "label": "Reason",
    "kind": "text",
    "required": true,
    "maxLength": 500
  }
};
