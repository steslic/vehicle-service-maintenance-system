import { filterViews, type FilterView } from "@/lib/filter-contract";
import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { authorizedReadSnapshot } from "@/lib/server/read-authorization";
import { filterReadResource } from "@/lib/server/filter-metadata";
import { readGuiCatalog } from "@/lib/server/gui-metadata";
import { ApiError, errorResponse, jsonResponse } from "@/lib/server/api-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const actor = await authenticateWorkflowActor(request);
    const params = new URL(request.url).searchParams;
    const resource = params.get("resource") as FilterView;
    if (params.getAll("resource").length !== 1 || [...params.keys()].some(key => key !== "resource") || !filterViews.includes(resource)) throw new ApiError(400, "INVALID_SCREEN", "Choose a supported screen.");
    const readResource = filterReadResource(resource);
    return jsonResponse(await authorizedReadSnapshot(readResource, {userId: actor.userId, resource: readResource}, async connection => (await readGuiCatalog(connection)).screen(resource)));
  } catch (error) { return errorResponse(error); }
}
