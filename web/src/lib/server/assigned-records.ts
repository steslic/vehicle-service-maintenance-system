import "server-only";
import type { AuthorizedReadScope } from "./read-authorization";

/** The shared service is not a native person: filter using the verified profile
 * inside the authorized data snapshot, never a browser-supplied technician ID. */
export function assignedRecordFilter(resource: string, scope: AuthorizedReadScope) {
  if (scope.scope !== "assigned") return { clause: "", values: [] as number[] };
  return {
    clause: resource === "repairs"
      ? "EXISTS (SELECT 1 FROM ServiceAppointment assigned WHERE assigned.AppointmentID = Repair.AppointmentID AND assigned.TechnicianID = ?)"
      : "TechnicianID = ?",
    values: [scope.technicianId!],
  };
}
