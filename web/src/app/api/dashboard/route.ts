import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { getDashboard } from "@/lib/server/dashboard";
import { requireBusinessReadAccess } from "@/lib/server/read-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const access = await requireBusinessReadAccess(request, "dashboard");
    return jsonResponse(await getDashboard(access));
  } catch (error) {
    return errorResponse(error);
  }
}
