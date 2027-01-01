import { NextResponse } from "next/server";
import { bogotaDate } from "@lino/core";
import { getDb } from "@lino/db";
import { runNightlyJob } from "@/server/jobs/nightly";
import { isCronAuthorized } from "@/server/cron-auth";
import { errorResponse } from "@/server/errors";

export const dynamic = "force-dynamic";

// Job de las 23:00 (Bogotá): acumula rendimientos, sincroniza integraciones y luego escribe los snapshots.
// Un usuario que falla no detiene a los demás, pero el job responde 500 si fallan rendimientos o snapshots.
async function run(request: Request): Promise<NextResponse> {
  if (!isCronAuthorized(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  try {
    const today = bogotaDate(new Date().toISOString());
    const result = await runNightlyJob(getDb(), process.env, today);
    return NextResponse.json(result, { status: result.ok ? 200 : 500 });
  } catch (error) {
    return errorResponse(error);
  }
}

export function GET(request: Request) {
  return run(request);
}

export function POST(request: Request) {
  return run(request);
}
