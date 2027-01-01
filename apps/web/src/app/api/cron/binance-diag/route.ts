import { NextResponse } from "next/server";
import { type Db, getDb, withUserContext } from "@lino/db";
import { isCronAuthorized } from "@/server/cron-auth";
import { readBinance, signQuery, type BinanceCredentials } from "@/server/integrations/binance";
import { ProviderError } from "@/server/integrations/types";
import { errorResponse } from "@/server/errors";
import { findCredentialRow, readStored } from "@/server/integrations/service";
import { recordAuditFact } from "@/server/audit";
import { listUserIds } from "@/server/snapshots";

// DIAGNÓSTICO TEMPORAL: borrar esta ruta (y su entrada en vercel.json) al terminar la investigación.
// Solo llama a endpoints de lectura de Binance con las credenciales guardadas. Nunca devuelve la clave ni el secreto.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const API_BASE = "https://api.binance.com";
const TIMEOUT_MS = 10_000;
const RECV_WINDOW = "5000";
const MAX_BODY_CHARS = 20 * 1024;
const SPOT_PATH = "/api/v3/account";

interface EndpointSpec {
  name: string;
  method: "GET" | "POST";
  path: string;
  params: Record<string, string>;
}

const ENDPOINTS: readonly EndpointSpec[] = [
  { name: "apiRestrictions", method: "GET", path: "/sapi/v1/account/apiRestrictions", params: {} },
  { name: "spotAccount", method: "GET", path: SPOT_PATH, params: {} },
  { name: "userAsset", method: "POST", path: "/sapi/v3/asset/getUserAsset", params: { needBtcValuation: "false" } },
  { name: "fundingAsset", method: "POST", path: "/sapi/v1/asset/get-funding-asset", params: { needBtcValuation: "true" } },
  { name: "earnFlexible", method: "GET", path: "/sapi/v1/simple-earn/flexible/position", params: { current: "1", size: "100" } },
  { name: "earnLocked", method: "GET", path: "/sapi/v1/simple-earn/locked/position", params: { current: "1", size: "100" } },
  { name: "walletBalance", method: "GET", path: "/sapi/v1/asset/wallet/balance", params: { quoteAsset: "USDT" } },
  {
    name: "walletBalanceDetail",
    method: "GET",
    path: "/sapi/v1/asset/wallet/balance",
    params: { quoteAsset: "USDT", needBalanceDetail: "true" },
  },
  { name: "stakingPosition", method: "GET", path: "/sapi/v1/staking/position", params: { product: "STAKING" } },
  { name: "equityBalance", method: "GET", path: "/sapi/v1/equity/balance", params: {} },
  { name: "stockBalance", method: "GET", path: "/sapi/v1/stock/balance", params: {} },
  { name: "tokenizedAssets", method: "GET", path: "/sapi/v1/equity/market/tokenized-assets", params: {} },
  { name: "bstocksBalance", method: "GET", path: "/sapi/v1/bstocks/balance", params: {} },
  { name: "equityPositions", method: "GET", path: "/sapi/v1/equity/positions", params: {} },
  { name: "equityAccountBalance", method: "GET", path: "/sapi/v1/equity/account/balance", params: {} },
];

const TOOL_NAME = "binance.diag";
const ACTOR = { actorType: "system" as const, actorLabel: "binance-diag" };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isZero = (value: unknown): boolean => typeof value === "string" && /^0+(\.0+)?$/.test(value);

// Cuerpo tal cual (JSON si se puede). Spot se filtra a los activos con saldo para no devolver decenas de filas vacías.
function shapeBody(spec: EndpointSpec, text: string): unknown {
  let value: unknown = text;
  try {
    value = JSON.parse(text);
  } catch {
    // Respuesta que no es JSON (por ejemplo, una página de bloqueo): se devuelve como texto.
  }
  if (spec.path === SPOT_PATH && isRecord(value) && Array.isArray(value.balances)) {
    const balances = value.balances.filter(
      (row) => isRecord(row) && (!isZero(row.free) || !isZero(row.locked)),
    );
    value = { balances };
  }
  const serialized = JSON.stringify(value);
  return serialized.length > MAX_BODY_CHARS ? { truncated: true, preview: serialized.slice(0, MAX_BODY_CHARS) } : value;
}

async function callEndpoint(spec: EndpointSpec, creds: BinanceCredentials) {
  const query = new URLSearchParams({ ...spec.params, timestamp: String(Date.now()), recvWindow: RECV_WINDOW }).toString();
  const url = `${API_BASE}${spec.path}?${query}&signature=${signQuery(query, creds.apiSecret)}`;
  const base = { name: spec.name, method: spec.method, path: spec.path };
  try {
    const response = await fetch(url, {
      method: spec.method,
      headers: { "X-MBX-APIKEY": creds.apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    return { ...base, status: response.status, body: shapeBody(spec, text) };
  } catch (error) {
    // Solo el nombre del error: el mensaje de red podría incluir la URL firmada.
    return { ...base, status: null, body: { error: error instanceof Error ? error.name : "error" } };
  }
}

// Reemplaza la clave y el secreto por "[oculto]" en el JSON completo, también en su forma escapada.
function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    for (const form of [secret, JSON.stringify(secret).slice(1, -1)]) {
      if (form.length > 0) out = out.split(form).join("[oculto]");
    }
  }
  return out;
}

interface CredentialReport {
  index: number;
  endpoints?: unknown[];
  lino?: unknown;
  error?: string;
  saved?: boolean;
  saveError?: string;
}

// Lectura de Lino con el mismo código que usa la sincronización. Solo el mensaje de ProviderError (en español) sale en el reporte.
async function readLino(creds: BinanceCredentials) {
  try {
    const snapshot = await readBinance(creds);
    const { ownBalance, holdings } = snapshot.root;
    return {
      ownBalance,
      holdings: holdings.map((holding) => ({
        assetSymbol: holding.assetSymbol,
        quantity: holding.quantity,
        priceLocal: holding.priceLocal,
        valueLocal: holding.valueLocal,
      })),
      warnings: [...snapshot.warnings],
    };
  } catch (error) {
    if (error instanceof ProviderError) return { error: error.message };
    return { error: error instanceof Error ? error.name : "error" };
  }
}

// Guarda el JSON ya redactado de cada credencial en la bitácora del dueño. Si falla, deja el nombre del error en el reporte.
async function saveReport(
  db: Db,
  userId: string,
  credentialId: string,
  region: string | null,
  report: CredentialReport,
  credential: unknown,
) {
  try {
    await withUserContext(db, userId, (tx) =>
      recordAuditFact(tx, {
        userId,
        actor: ACTOR,
        toolName: TOOL_NAME,
        entityType: "integration",
        entityId: credentialId,
        after: { region, credential },
      }),
    );
    report.saved = true;
  } catch (error) {
    report.saved = false;
    report.saveError = error instanceof Error ? error.name : "error";
  }
}

export async function GET(request: Request) {
  if (!isCronAuthorized(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  try {
    const db = getDb();
    const userIds = await listUserIds(db);
    const secrets: string[] = [];
    const region = process.env.VERCEL_REGION ?? null;
    const credentials: CredentialReport[] = [];
    // Dueño y id de cada credencial, para guardar su fila en la bitácora. No se devuelven.
    const owners: Array<{ userId: string; credentialId: string; report: CredentialReport }> = [];

    for (const userId of userIds) {
      const row = await withUserContext(db, userId, (tx) => findCredentialRow(tx, userId, "binance"));
      if (!row) continue;

      const index = credentials.length;
      const report: CredentialReport = { index };
      credentials.push(report);
      owners.push({ userId, credentialId: row.id, report });

      let creds: BinanceCredentials;
      try {
        const stored = readStored(row, userId);
        if (stored.provider !== "binance") throw new Error("Proveedor inesperado");
        creds = stored.creds;
      } catch (error) {
        report.error = error instanceof Error ? error.message : "No pudimos leer las credenciales.";
        continue;
      }

      secrets.push(creds.apiKey, creds.apiSecret);
      const endpoints: unknown[] = [];
      for (const spec of ENDPOINTS) {
        endpoints.push(await callEndpoint(spec, creds));
      }
      report.endpoints = endpoints;
      report.lino = await readLino(creds);
    }

    // Cada fila lleva { region, credential } ya redactado. El estado de guardado se añade después, así que no entra en la fila.
    for (const owner of owners) {
      const credential: unknown = JSON.parse(redact(JSON.stringify(owner.report), secrets));
      await saveReport(db, owner.userId, owner.credentialId, region, owner.report, credential);
    }

    const payload = JSON.stringify({ region, credentials });
    const safe = redact(payload, secrets);
    return new Response(safe, {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
