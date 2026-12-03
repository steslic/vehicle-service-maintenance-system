import type { RecordAction } from "./record-contract";

export type AppointmentCreation = {
  resource: "appointments"; title: string;
  availability: "ready" | "unavailable";
  action: RecordAction | null;
};
