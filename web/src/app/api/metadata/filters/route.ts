import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { getFilterMetadata, parseFilterView } from "@/lib/server/filter-metadata";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const actor = await authenticateWorkflowActor(request);
    const view = parseFilterView(new URL(request.url).searchParams);
    return jsonResponse(await getFilterMetadata(view, actor.userId));
  } catch (error) { return errorResponse(error); }
}
