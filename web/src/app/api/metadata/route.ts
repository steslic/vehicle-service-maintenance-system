import { errorResponse, jsonResponse } from "@/lib/server/api-errors";
import { getWorkflowMetadata } from "@/lib/server/metadata";
import { requireMetadataReadAccess } from "@/lib/server/read-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const access = await requireMetadataReadAccess(request);
    return jsonResponse(await getWorkflowMetadata(access));
  } catch (error) {
    return errorResponse(error);
  }
}
