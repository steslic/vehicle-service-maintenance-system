import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scopeForRole, type ReadResource } from "../src/lib/server/read-policy";
import policy from "../src/lib/server/read-policy.json";

const resources: ReadResource[] = ["appointments", "dashboard", "metadata", "audit", "history", "repairs", "parts", "invoices"];
describe("reviewable server read policy", () => {
  it.each([
    ["Service Advisor", ["shop", "shop", "workflow", null, null, "shop", "shop", "shop"]],
    ["Technician", ["assigned", null, "workflow", null, null, "assigned", "shop", null]],
    ["Manager", ["shop", "shop", "workflow", "shop", "shop", "shop", "shop", "shop"]],
  ] as const)("declares minimal grants for %s", (role, scopes) => {
    resources.forEach((resource, index) => {
      if (scopes[index]) expect(scopeForRole(role, resource)).toBe(scopes[index]);
      else expect(() => scopeForRole(role, resource)).toThrow(expect.objectContaining({ status: 403 }));
    });
  });
  it.each(["Unknown", "manager", "constructor", "__proto__", "toString"])("denies unknown or inherited role %s", (role) => {
    expect(() => scopeForRole(role, "appointments")).toThrow(expect.objectContaining({ status: 403 }));
  });
  it.each([null, [], {}, { version: 2, roles: {} }, { version: 1, roles: [], fallback: "Manager" },
    { version: 1, roles: { Manager: { dashboard: "assigned" } } },
    { version: 1, roles: { Manager: { security: "shop" } } },
    { version: 1, roles: { Manager: { audit: true } } },
    { version: 1, roles: { "": {} } }, { version: 1, roles: { Manager: [] } },
  ])("fails closed on malformed policy %j", (document) => {
    expect(() => scopeForRole("Manager", "appointments", document)).toThrow(expect.objectContaining({ status: 503 }));
  });
  it("keeps baseline scopes within existing native role read grants", () => {
    const sql = readFileSync(new URL("../../sql/08_application_security.sql", import.meta.url), "utf8");
    const native = { "Service Advisor": "role_service_advisor", Technician: "role_technician", Manager: "role_manager" };
    for (const [role, grants] of Object.entries(policy.roles)) {
      const nativeRole = native[role as keyof typeof native];
      for (const [resource, scope] of Object.entries(grants)) {
        const tables = resource === "appointments" ? [scope === "assigned" ? "vw_MyAppointments" : "ServiceAppointment"]
          : resource === "dashboard" ? ["ServiceAppointment", "Repair", "Part", "Invoice"]
          : resource === "repairs" ? [scope === "assigned" ? "vw_MyRepairs" : "Repair"] : resource === "parts" ? ["Part"] : resource === "invoices" ? ["Invoice"]
          : resource === "audit" ? ["AuditLog"] : resource === "history" ? ["vw_AuditTrail"] : [];
        for (const table of tables) {
          if (table === "Repair" && role === "Service Advisor") {
            const grant = sql.split("\n").find(line => line.startsWith("GRANT SELECT (") && line.includes(".Repair TO 'role_service_advisor'"));
            expect(grant).toContain("`LaborHours`"); expect(grant).toContain("`Status`");
            expect(grant).not.toContain("`ActualLaborCost`");
          } else expect(sql).toContain(`GRANT SELECT ON vehicle_service_maintenance.${table} TO '${nativeRole}';`);
        }
        if (resource === "metadata") expect(sql).toContain(`GRANT EXECUTE ON PROCEDURE vehicle_service_maintenance.sp_ListIndicatorValues TO '${nativeRole}';`);
      }
    }
  });
});
