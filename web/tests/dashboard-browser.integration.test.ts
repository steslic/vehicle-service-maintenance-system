import { afterAll, beforeAll, describe, it, expect as check } from "vitest";
import { chromium, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync, statSync } from "node:fs";
import { scalar, startBrowserFixture, stopFixture } from "./support/api-fixture";
import { api, configureAudit } from "./support/workflow-audit";

// Real production Next handlers, private OIDC/Redis, and the fresh GUI service's
// exact grants/delegations. No browser routes or application APIs are mocked.
let browser: Browser, app: ChildProcess, appUrl: string, date: string;
let excludedId: number;
const contexts: BrowserContext[] = [];
const ids: number[] = [];

beforeAll(async () => {
  if (process.env.VSM_FIXTURE_GUI_SETUP !== "1") throw new Error("Use npm run test:dashboard");
  const reserve = createServer();
  await new Promise<void>(resolve => reserve.listen(0, "127.0.0.1", resolve));
  const address = reserve.address();
  if (!address || typeof address === "string") throw new Error("Private app port unavailable");
  const port = address.port;
  await new Promise<void>(resolve => reserve.close(() => resolve()));
  appUrl = `https://localhost:${port}`;
  await startBrowserFixture(appUrl); configureAudit(appUrl);
  app = spawn(process.execPath, ["tests/support/audit-app.mjs"], {
    env: { ...process.env, NODE_ENV: "production", VSM_AUDIT_PORT: String(port), NEXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  app.stderr?.on("data", () => {});
  await new Promise<void>((resolve, reject) => {
    app.once("message", () => resolve()); app.once("exit", () => reject(new Error("Private app failed to start")));
  });
  browser = await chromium.launch(process.env.VSM_BROWSER_CHANNEL ? { channel: process.env.VSM_BROWSER_CHANNEL } : {});
  date = String(await scalar("SELECT DATE_FORMAT(UTC_DATE()+INTERVAL 4000 DAY,'%Y-%m-%d')"));
  const form = await api("appointments/create");
  for (let hour = 0; hour < 21; hour++) {
    const result = await api("workflow/actions", { intent: "create", resource: "appointments", actionId: form.action.id,
      parameters: { customerId: 1, vehicleId: 5, technicianId: hour === 20 ? 2 : 1,
        appointmentDateTime: `${date} ${String(hour).padStart(2, "0")}:00:00`,
        serviceRequestDescription: `Dashboard demonstration ${hour}`, estimatedDuration: 30 } });
    if (hour === 20) excludedId = result.recordId; else ids.push(result.recordId);
  }
}, 60000);

afterAll(async () => {
  await Promise.all(contexts.map(context => context.close())); await browser?.close();
  if (app && app.exitCode === null) {
    app.kill("SIGTERM"); await new Promise<void>(resolve => app.once("exit", () => resolve()));
  }
  await stopFixture();
}, 30000);

async function signedIn(subject: "manager" | "advisor" | "technician"): Promise<Page> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(`${appUrl}/dashboard`);
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await page.getByLabel("Test employee").selectOption(subject);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign Out", exact: true })).toBeVisible();
  return page;
}

describe("daily dashboard → metric → paged grid → ODS record in a real browser", () => {
  it("selects the report date, requests separate bounded pages, sorts on the server and opens a record", async () => {
    const page = await signedIn("manager");
    const requests: URL[] = [];
    page.on("request", request => {
      const url = new URL(request.url()); if (url.pathname === "/api/appointments") requests.push(url);
    });
    await page.getByLabel("Report date (UTC)").fill(date);
    await page.getByRole("button", { name: "Apply filters", exact: true }).click();
    await expect(page).toHaveURL(`${appUrl}/dashboard?date=${date}`);
    const metric = page.getByRole("link").filter({ has: page.getByRole("heading", { name: "Scheduled appointments", exact: true }) });
    await expect(metric).toContainText("21");
    const offset = statSync(process.env.VSM_AUDIT_SQL_LOG!).size;
    await metric.click();
    await expect(page).toHaveURL(`${appUrl}/appointments?date=${date}`);
    await expect(page.getByText("21 matching records", { exact: true })).toBeVisible();
    const viewport = page.locator('[data-grid-viewport="appointments"]');
    await expect(viewport.getByText("Dashboard demonstration 0", { exact: true })).toBeVisible();
    const firstSize = Number(requests[0].searchParams.get("pageSize"));
    check(firstSize).toBeGreaterThan(0); check(firstSize).toBeLessThan(21);
    await page.getByRole("link", { name: "Next", exact: true }).click();
    await expect(viewport.getByText(`Dashboard demonstration ${firstSize}`, { exact: true })).toBeVisible();
    check(requests.some(url => Number(url.searchParams.get("page")) > 1)).toBe(true);
    check(requests.every(url => url.searchParams.get("date") === date && Number(url.searchParams.get("pageSize")) <= 100)).toBe(true);
    const sorted = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/api/appointments" && url.searchParams.get("direction") === "desc";
    });
    await page.getByRole("columnheader", { name: /Scheduled time/ }).getByRole("link").click();
    check((await sorted).status()).toBe(200);
    await expect(viewport.getByText("Dashboard demonstration 20", { exact: true })).toBeVisible();
    check(requests.at(-1)!.searchParams.get("direction")).toBe("desc");
    check(requests.at(-1)!.searchParams.get("page")).toBe("1");
    const first = viewport.getByRole("link", { name: /^Open appointments:/ }).first();
    await expect(first).toHaveAttribute("href", `/appointments/${excludedId}`); await first.click();
    await expect(page).toHaveURL(`${appUrl}/appointments/${excludedId}`);
    await expect(page.getByRole("region", { name: "Record details" })).toContainText("Dashboard demonstration 20");
    // Inspect executed ODS projections, independently of the browser's page URLs.
    const sql = readFileSync(process.env.VSM_AUDIT_SQL_LOG!).subarray(offset).toString();
    const reads = sql.split(/\n(?=\d{4}-\d{2}-\d{2}T)/).filter(line => /Execute\s+SELECT ServiceAppointment\.AppointmentID AS appointmentId/.test(line));
    check(reads.length).toBeGreaterThan(1);
    check(reads.every(line => /LIMIT \d+ OFFSET \d+/.test(line) || /AppointmentID = \d+ LIMIT 1/.test(line))).toBe(true);
  }, 30000);

  it("keeps zero-result catalog statuses clickable and renders the empty drill-down", async () => {
    const page = await signedIn("advisor");
    await page.goto(`${appUrl}/dashboard?date=1000-01-01`);
    const statuses = page.getByRole("heading", { name: "Appointments by status", exact: true }).locator("..");
    const completed = statuses.getByRole("link", { name: "Completed 0", exact: true });
    await expect(completed).toBeVisible(); await completed.click();
    await expect(page).toHaveURL(`${appUrl}/appointments?date=1000-01-01&status=Completed`);
    await expect(page.getByText("0 matching records", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "No records on this page" })).toBeVisible();
  }, 30000);

  it("denies the shop dashboard and other technicians' records independently of hidden controls", async () => {
    const page = await signedIn("technician");
    await expect(page.getByRole("heading", { name: "Access restricted" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Overview", exact: true })).toHaveCount(0);
    check((await page.request.get(`${appUrl}/api/dashboard?date=${date}&role=Manager`)).status()).toBe(403);
    await page.goto(`${appUrl}/appointments?date=${date}`);
    await expect(page.getByText("20 matching records", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Create appointment", exact: true })).toHaveCount(0);
    const response = await page.request.get(`${appUrl}/api/appointments?date=${date}&pageSize=100&technicianId=2&role=Manager`);
    check(response.status()).toBe(200);
    check((await response.json()).records.map((row: { appointmentId: number }) => row.appointmentId)).toEqual(ids);
    check((await page.request.get(`${appUrl}/api/records/appointments/${excludedId}`)).status()).toBe(404);
    await page.goto(`${appUrl}/appointments/${excludedId}`);
    await expect(page.getByRole("region", { name: "Record details" })).toHaveCount(0);
  }, 30000);

  it("rejects unsigned HTTP requests", async () => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true }); contexts.push(context);
    check((await context.request.get(`${appUrl}/api/dashboard?date=${date}`)).status()).toBe(401);
    check((await context.request.get(`${appUrl}/api/appointments?date=${date}`)).status()).toBe(401);
  });
});
