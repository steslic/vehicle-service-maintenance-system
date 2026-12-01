import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { getDashboard } from "@/lib/server/dashboard";
import { requireBusinessReadAccess } from "@/lib/server/read-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    await requireBusinessReadAccess();
    return jsonResponse(await getDashboard());
  } catch (error) {
    return errorResponse(error);
  }
}
