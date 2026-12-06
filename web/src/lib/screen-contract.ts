import type { DetailField } from "./record-contract";
import type { FilterView } from "./filter-contract";

export type ScreenMetadata = {
  resource: FilterView; title: string; listTitle: string; help: string;
  fields: DetailField[]; gridFields: DetailField[]; recordKey?: string; recordLabelKey?: string;
};
