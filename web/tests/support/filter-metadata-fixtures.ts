import type { FilterView } from "../../src/lib/filter-contract";
import { buildFilterMetadata } from "../../src/lib/server/filter-metadata";
import { GuiCatalog } from "../../src/lib/server/gui-metadata";
import { fixtureGuiRows } from "./gui-fixtures";

export function fixtureFilterMetadata(view: FilterView) {
  const catalogs = {
    audit_action: ["Update", "Rejected"], appointment_status: ["Scheduled", "Checked In"],
    repair_status: ["Open", "Completed"], invoice_status: ["Draft", "Finalized"],
  };
  const rows = fixtureGuiRows().filter(row => !Object.hasOwn(catalogs,row.indicatorName));
  for (const [domain,options] of Object.entries(catalogs)) options.forEach((value,index)=>rows.push({indicatorName:domain,valueCode:value,description:value,displayOrder:index}));
  return buildFilterMetadata(view,new GuiCatalog(rows));
}
