import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { getGuiPermissions } from "@/lib/server/gui-permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try { return jsonResponse(await getGuiPermissions(await authenticateWorkflowActor(request))); }
  catch (error) { return errorResponse(error); }
}
