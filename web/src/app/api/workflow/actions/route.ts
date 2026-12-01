import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { workflowCommand } from "@/lib/server/workflow-contract";
import { checkWorkflowOrigin, readWorkflowBody } from "@/lib/server/workflow-request";
import { executeWorkflowAction } from "@/lib/server/workflow-write";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    checkWorkflowOrigin(request);
    const actor = await authenticateWorkflowActor(request);
    const command = workflowCommand(await readWorkflowBody(request), actor);
    return jsonResponse(await executeWorkflowAction(command));
  } catch (error) {
    const response = errorResponse(error);
    if (response.status === 401) response.headers.set("WWW-Authenticate", "Bearer");
    return response;
  }
}
