import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { listTemporalHistory } from "@/lib/server/history";
import { parseHistoryFilters } from "@/lib/server/history-filters";
import { parsePagination } from "@/lib/server/pagination";
import { requireAuditReadAccess } from "@/lib/server/read-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    await requireAuditReadAccess();
    const params = new URL(request.url).searchParams;
    return jsonResponse(await listTemporalHistory(parseHistoryFilters(params), parsePagination(params)));
  } catch (error) {
    return errorResponse(error);
  }
}
