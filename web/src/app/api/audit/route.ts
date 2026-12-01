import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { listAuditHistory } from "@/lib/server/audit";
import { parseAuditFilters } from "@/lib/server/audit-filters";
import { parsePagination } from "@/lib/server/pagination";
import { requireAuditReadAccess } from "@/lib/server/read-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    await requireAuditReadAccess();
    const params = new URL(request.url).searchParams;
    return jsonResponse(await listAuditHistory(parseAuditFilters(params), parsePagination(params)));
  } catch (error) {
    return errorResponse(error);
  }
}
