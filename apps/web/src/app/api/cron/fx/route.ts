import { NextResponse } from "next/server";
import { getDb } from "@lino/db";
import { isCronAuthorized } from "@/server/cron-auth";
import { errorResponse } from "@/server/errors";
import { syncTrm } from "@/server/fx";

export const dynamic = "force-dynamic";

// Job de las 06:00 (Bogotá): TRM oficial. Vercel Cron llama con GET.
async function run(request: Request): Promise<NextResponse> {
  if (!isCronAuthorized(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  try {
    const { stored } = await syncTrm(getDb());
    return NextResponse.json({ ok: true, stored });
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
