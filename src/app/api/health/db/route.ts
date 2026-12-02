import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await getDb().query("SELECT editor_key FROM public.questions LIMIT 1");

    return Response.json({ database: "ok" });
  } catch (error) {
    console.error("Database health check failed:", error);

    return Response.json({ database: "unavailable" }, { status: 503 });
  }
}
