import type { RecordAction } from "./record-contract";

export type AppointmentCreation = {
  resource: "appointments"; title: string; help?: string;
  availability: "ready" | "unavailable";
  action: RecordAction | null;
};
