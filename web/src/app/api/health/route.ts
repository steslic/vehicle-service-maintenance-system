import { checkDatabaseConnection } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  try {
    await checkDatabaseConnection();
    return Response.json({ status: "ok" }, { headers });
  } catch {
    // Configuration, authentication, capacity, and connectivity failures share
    // one public response. Never serialize or log the driver's error object.
    return Response.json(
      { error: { code: "DATABASE_UNAVAILABLE", message: "Service temporarily unavailable." } },
      { status: 503, headers },
    );
  }
}
