import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { workflowCommand } from "@/lib/server/workflow-contract";
import { checkWorkflowOrigin, readWorkflowBody } from "@/lib/server/workflow-request";
import { executeWorkflowAction } from "@/lib/server/workflow-write";
import { executePresentedAction } from "@/lib/server/presented-action";
import { executeAppointmentCreation } from "@/lib/server/appointment-creation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    checkWorkflowOrigin(request);
    const actor = await authenticateWorkflowActor(request);
    const body = await readWorkflowBody(request);
    if (body && typeof body === "object" && !Array.isArray(body) && Object.hasOwn(body, "intent")) {
      return jsonResponse(await executeAppointmentCreation(body as Record<string, unknown>, actor));
    }
    if (body && typeof body === "object" && !Array.isArray(body) && Object.hasOwn(body, "actionId")) {
      return jsonResponse(await executePresentedAction(body as Record<string, unknown>, actor));
    }
    const command = workflowCommand(body, actor);
    return jsonResponse(await executeWorkflowAction(command));
  } catch (error) {
    const response = errorResponse(error);
    if (response.status === 401) response.headers.set("WWW-Authenticate", "Bearer");
    return response;
  }
}
