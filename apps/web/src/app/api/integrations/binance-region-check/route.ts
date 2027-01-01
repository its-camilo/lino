import { NextResponse } from "next/server";

// Diagnóstico temporal de región para verificar Binance en producción. Se borra después.
// No usa credenciales ni devuelve datos de cuentas: solo la región y los códigos HTTP.
export const dynamic = "force-dynamic";

async function statusOf(url: string): Promise<number | null> {
  try {
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    return response.status;
  } catch {
    return null;
  }
}

export async function GET() {
  const [ping, restrictions] = await Promise.all([
    statusOf("https://api.binance.com/api/v3/ping"),
    statusOf("https://api.binance.com/sapi/v1/account/apiRestrictions"),
  ]);

  return NextResponse.json(
    {
      region: process.env.VERCEL_REGION ?? null,
      ping: { status: ping },
      restrictions: { status: restrictions },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
