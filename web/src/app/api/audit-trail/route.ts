import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { requireAuditReadAccess } from "@/lib/server/read-access";
import { listTemporalTrail, parseTemporalTrailFilters } from "@/lib/server/temporal-trail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const access = await requireAuditReadAccess(request, "audit");
    return jsonResponse(await listTemporalTrail(parseTemporalTrailFilters(new URL(request.url).searchParams), access));
  } catch (error) { return errorResponse(error); }
}
