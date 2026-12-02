import { operationalRoute } from "@/lib/server/operational-route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) { return operationalRoute(request, "invoices"); }
