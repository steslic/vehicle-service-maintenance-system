import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openPool = vi.hoisted(() => vi.fn(() => { throw new Error("Database must not be opened"); }));
vi.mock("../src/lib/server/db", () => ({ getDatabasePool: openPool }));
// Real production access gate; no successful identity is fabricated in this file.
import { GET as appointments } from "../src/app/api/appointments/route";
import { GET as appointmentCreate } from "../src/app/api/appointments/create/route";
import { GET as appointmentOptions } from "../src/app/api/appointments/options/route";
import { GET as dashboard } from "../src/app/api/dashboard/route";
import { GET as metadata } from "../src/app/api/metadata/route";
import { GET as screenMetadata } from "../src/app/api/metadata/screens/route";
import { GET as filterMetadata } from "../src/app/api/metadata/filters/route";
import { GET as audit } from "../src/app/api/audit/route";
import { GET as temporalTrail } from "../src/app/api/audit-trail/route";
import { GET as history } from "../src/app/api/history/route";
import { GET as repairs } from "../src/app/api/repairs/route";
import { GET as parts } from "../src/app/api/parts/route";
import { GET as invoices } from "../src/app/api/invoices/route";

beforeEach(() => vi.stubEnv("WORKFLOW_AUTH_ISSUER", ""));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

const routes: { path: string; get: (request: Request) => Promise<Response> }[] = [
  { path: "appointments", get: appointments },
  { path: "appointments/create", get: appointmentCreate },
  { path: "appointments/options", get: appointmentOptions },
  { path: "dashboard", get: dashboard },
  { path: "metadata", get: metadata },
  { path: "metadata/filters", get: filterMetadata },
  { path: "metadata/screens", get: screenMetadata },
  { path: "audit", get: audit },
  { path: "audit-trail", get: temporalTrail },
  { path: "history", get: history },
  { path: "repairs", get: repairs },
  { path: "parts", get: parts },
  { path: "invoices", get: invoices },
];
const claims: Record<string, string>[] = [
  {},
  { "x-user-id": "1", "x-role": "Manager", authorization: "Bearer unverified-browser-token" },
  { cookie: "userId=1; role=Manager; session=unverified", "x-authenticated-user": "mgr_mike" },
];

describe.each(routes)("real /api/$path access boundary", ({ path, get }) => {
  it.each(claims)("rejects unverified identity claims before any database work: %j", async (headers) => {
    const response = await get(new Request(`http://localhost/api/${path}?actorId=1&role=Manager`, { headers }));
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      error: { code: "AUTHENTICATION_UNAVAILABLE", message: "Service temporarily unavailable." },
    });
    expect(openPool).not.toHaveBeenCalled();
  });

  it("verifies identity before parsing even invalid input", async () => {
    const response = await get(new Request(`http://localhost/api/${path}?page=0&pageSize=999`));
    expect(response.status).toBe(503);
    expect(openPool).not.toHaveBeenCalled();
  });
});
