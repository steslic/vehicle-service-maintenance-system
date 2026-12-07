import { errorResponse,jsonResponse } from "@/lib/server/api-errors";
import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { maintenanceOptions } from "@/lib/server/maintenance";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:Request) {
  try {return jsonResponse(await maintenanceOptions(new URL(request.url).searchParams,await authenticateWorkflowActor(request)));}
  catch(error) {return errorResponse(error);}
}
