import { NextResponse } from "next/server";
import { bogotaDate } from "@lino/core";
import { getDb } from "@lino/db";
import { isCronAuthorized } from "@/server/cron-auth";
import { errorResponse } from "@/server/errors";
import { listUserIds, snapshotUser } from "@/server/snapshots";

export const dynamic = "force-dynamic";

// Job de las 23:00 (Bogotá): snapshots del día para cada usuario.
// Un usuario que falla no detiene a los demás, pero el job responde 500 para que se vea en los logs.
async function run(request: Request): Promise<NextResponse> {
  if (!isCronAuthorized(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  try {
    const db = getDb();
    const today = bogotaDate(new Date().toISOString());
    const userIds = await listUserIds(db);

    let failed = 0;
    for (const userId of userIds) {
      try {
        await snapshotUser(db, userId, today);
      } catch (error) {
        failed += 1;
        console.error("Snapshot fallido para un usuario:", error instanceof Error ? error.message : "error");
      }
    }

    const body = { ok: failed === 0, date: today, users: userIds.length, failed };
    return NextResponse.json(body, { status: failed === 0 ? 200 : 500 });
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
