import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { GuiCatalog, type IndicatorRow } from "../../src/lib/server/gui-metadata";

/** Tests consume the SQL seed, not a second screen-definition implementation. */
export function fixtureGuiRows(): IndicatorRow[] {
  const source = readFileSync(resolve(process.cwd(), "../sql/06_sample_data.sql"), "utf8");
  const blocks = [...source.matchAll(/INSERT INTO `?IndicatorValue`?\s*\([^;]+?\)\s*VALUES\s*([\s\S]*?);/g)];
  return blocks.flatMap(block => [...block[1].matchAll(/\(\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'\s*,\s*(\d+)\s*\)/g)]
    .map(row => ({indicatorName:row[1].replaceAll("''", "'"),valueCode:row[2].replaceAll("''", "'"),description:row[3].replaceAll("''", "'"),displayOrder:Number(row[4])})));
}
export function fixtureGuiCatalog() { return new GuiCatalog(fixtureGuiRows()); }
