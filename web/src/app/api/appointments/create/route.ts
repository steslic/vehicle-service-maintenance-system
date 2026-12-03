import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { getAppointmentCreation } from "@/lib/server/appointment-creation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try { return jsonResponse(await getAppointmentCreation(await authenticateWorkflowActor(request))); }
  catch (error) { return errorResponse(error); }
}
