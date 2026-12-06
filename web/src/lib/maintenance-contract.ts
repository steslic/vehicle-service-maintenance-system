import type { DetailField, FormValues, RecordAction } from "./record-contract";
export type MaintenanceRecord = Record<string, string | number | null>;
export type MaintenanceScreen = {
  title: string; resource: string; key: string | null; record: MaintenanceRecord | null;
  keyFields: string[]; readOnly?: boolean; fields: DetailField[]; actions: RecordAction[];
};
export type MaintenanceRequest = { key: string | null; actionId: string; parameters: FormValues };
