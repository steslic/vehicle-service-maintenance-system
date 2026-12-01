import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { listAppointments } from "@/lib/server/appointments";
import { parsePagination } from "@/lib/server/pagination";
import { requireBusinessReadAccess } from "@/lib/server/read-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const access = await requireBusinessReadAccess(request, "appointments");
    const pagination = parsePagination(new URL(request.url).searchParams);
    return jsonResponse(await listAppointments(pagination, access));
  } catch (error) {
    return errorResponse(error);
  }
}
