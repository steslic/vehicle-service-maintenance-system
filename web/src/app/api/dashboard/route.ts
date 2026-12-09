import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { getDashboard } from "@/lib/server/dashboard";
import { requireBusinessReadAccess } from "@/lib/server/read-access";
import { parseOperationalFilters } from "@/lib/server/operational-filters";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const access = await requireBusinessReadAccess(request, "dashboard");
    // Reuse the operational date parser, retaining duplicate values for validation.
    const dates = new URLSearchParams();
    for (const date of new URL(request.url).searchParams.getAll("date")) dates.append("date", date);
    return jsonResponse(await getDashboard(access, parseOperationalFilters(dates, "appointments").date));
  } catch (error) {
    return errorResponse(error);
  }
}
