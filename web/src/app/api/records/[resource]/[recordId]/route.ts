import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { recordLocation } from "@/lib/server/record-schema";
import { resolveRecordDetail } from "@/lib/server/record-detail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ resource: string; recordId: string }> }) {
  try {
    const actor = await authenticateWorkflowActor(request);
    const params = await context.params;
    const { resource, recordId } = recordLocation(params.resource, params.recordId);
    return jsonResponse((await resolveRecordDetail(resource, recordId, { ...actor, resource })).detail);
  } catch (error) { return errorResponse(error); }
}
