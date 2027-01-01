import { NextResponse } from "next/server";
import { bogotaDate } from "@lino/core";
import { getDb } from "@lino/db";
import { runAccrualJob } from "@/server/accrual";
import { isCronAuthorized } from "@/server/cron-auth";
import { errorResponse } from "@/server/errors";
import { listUserIds } from "@/server/snapshots";

export const dynamic = "force-dynamic";

// Solo los rendimientos diarios de cajitas y CDT. El cron nocturno ya los corre antes de los snapshots;
// esta ruta sirve para ejecutarlos y verificarlos a mano. No tiene cron propio en vercel.json.
async function run(request: Request): Promise<NextResponse> {
  if (!isCronAuthorized(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  try {
    const db = getDb();
    const today = bogotaDate(new Date().toISOString());
    const result = await runAccrualJob(db, await listUserIds(db), today);
    const ok = result.failed === 0;
    return NextResponse.json({ ok, date: today, ...result }, { status: ok ? 200 : 500 });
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
