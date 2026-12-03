import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { listAppointmentOptions, parseAppointmentOptions } from "@/lib/server/appointment-options";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const actor = await authenticateWorkflowActor(request);
    return jsonResponse(await listAppointmentOptions(parseAppointmentOptions(new URL(request.url).searchParams), actor));
  } catch (error) { return errorResponse(error); }
}
