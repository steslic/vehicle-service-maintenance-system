import "server-only";
import { errorResponse, jsonResponse } from "./api-errors";
import { requireBusinessReadAccess } from "./read-access";
import { parsePagination } from "./pagination";
import { parseOperationalFilters } from "./operational-filters";
import { listOperational } from "./operational-lists";

export async function operationalRoute(request: Request, resource: "repairs" | "parts" | "invoices") {
  try {
    const access = await requireBusinessReadAccess(request, resource);
    const params = new URL(request.url).searchParams;
    return jsonResponse(await listOperational(resource, parsePagination(params), access, parseOperationalFilters(params, resource)));
  } catch (error) { return errorResponse(error); }
}
