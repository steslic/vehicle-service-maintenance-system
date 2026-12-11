/** Public API projections only. This module is safe to import in the browser. */
import type { FilterMetadata } from "./filter-contract";

export type StatusCount = { status: string; label?: string; count: number };
export type Dashboard = {
  date: string;
  timeZone: "UTC";
  filters: FilterMetadata;
  daily: {
    appointmentsScheduled: number;
    appointmentsByStatus: StatusCount[];
    repairsDated: number;
    repairsCompleted: number;
    revenue: string;
  };
  repairsByStatus: StatusCount[];
  lowInventoryParts: number;
};
export type Appointment = {
  appointmentId: number; vehicleId: number; technicianId: number;
  appointmentDateTime: string; status: string; estimatedDuration: number;
  vehicle: string; vin: string; serviceRequestDescription: string; assignedTechnician: string; regionName: string;
};
export type Repair = {
  repairId: number; appointmentId: number; repairDateTime: string;
  completionDateTime: string | null; status: string;
  vehicleId: number; technicianId: number; vehicle: string; vin: string; assignedTechnician: string;
  appointmentDateTime: string; appointmentStatus: string; repairType: string; repairDescription: string;
  laborHours: string | null; partsUsed: string | number;
};
export type Part = {
  partId: number; partNumber: string; partName: string; quantityOnHand: number;
  minimumInventoryLevel: number; active: number; availability: string;
};
export type Invoice = {
  invoiceId: number; appointmentId: number; invoiceDate: string;
  status: string; totalAmount: string;
};
export type Page<T> = { records: T[]; total: number; page: number; pageSize: number };
export type ListView = "appointments" | "repairs" | "parts" | "invoices";
export type View = "dashboard" | ListView;

export function listHref(view: ListView, filters: Record<string, string> = {}): string {
  const params = new URLSearchParams(filters);
  return `/${view}${params.size ? `?${params}` : ""}`;
}

export function dashboardLinks(date: string) {
  return {
    appointments: listHref("appointments", { date }),
    repairs: listHref("repairs", { date, dateField: "repair" }),
    completed: listHref("repairs", { date, dateField: "completion" }),
    revenue: listHref("invoices", { date, status: "Finalized" }),
    inventory: listHref("parts", { lowInventory: "true" }),
  };
}
