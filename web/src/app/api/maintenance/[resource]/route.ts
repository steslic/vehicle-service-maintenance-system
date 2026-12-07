import { errorResponse,jsonResponse } from "@/lib/server/api-errors";
import { authenticateWorkflowActor } from "@/lib/server/workflow-auth";
import { checkWorkflowOrigin,readWorkflowBody } from "@/lib/server/workflow-request";
import { executeMaintenance,listMaintenance,resolveMaintenance } from "@/lib/server/maintenance";
export const runtime="nodejs";
export const dynamic="force-dynamic";
type Context={params:Promise<{resource:string}>};
export async function GET(request:Request,context:Context) {
  try {
    const actor=await authenticateWorkflowActor(request),{resource}=await context.params,params=new URL(request.url).searchParams;
    if(params.has("key")) {
      if(params.getAll("key").length!==1 || [...params.keys()].some(key=>key!=="key")) return jsonResponse({error:{code:"INVALID_RECORD_REFERENCE"}},400);
      return jsonResponse((await resolveMaintenance(resource,params.get("key")==="new" ? null : params.get("key"),actor)).screen);
    }
    return jsonResponse(await listMaintenance(resource,params,actor));
  } catch(error) {return errorResponse(error);}
}
export async function POST(request:Request,context:Context) {
  try {checkWorkflowOrigin(request);const actor=await authenticateWorkflowActor(request);return jsonResponse(await executeMaintenance((await context.params).resource,await readWorkflowBody(request),actor));}
  catch(error) {return errorResponse(error);}
}
