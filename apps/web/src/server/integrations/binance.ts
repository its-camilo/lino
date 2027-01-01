import { createHmac } from "node:crypto";
import { add, dec, mul, toFixed } from "@lino/core";
import { type ProviderDeps, ProviderError, type ProviderSnapshot, type SyncHoldingInput } from "./types";

// Lectura de Binance con REST directo y clave de solo lectura (spec 7.1).
// Solo se usan endpoints GET o de consulta firmada. Lino nunca opera ni retira.
// Firma: HMAC-SHA256 hex del query string completo, con el parámetro signature al final.
//
// Una sola cuenta de Lino ("Binance") con un holding por activo. Las cantidades de Spot, Funding y
// Earn se suman por activo. No se usa /sapi/v1/asset/wallet/balance: no pudimos leer su documentación
// oficial para confirmar que dé cantidades por activo, y los endpoints por activo bastan.
// Los nombres de campo de Simple Earn tampoco se pudieron verificar en la documentación: confirmarlos con una clave real.

const API_BASE = "https://api.binance.com";
const PRICE_URLS = [`${API_BASE}/api/v3/ticker/price`, "https://data-api.binance.vision/api/v3/ticker/price"];
const RECV_WINDOW = 5000;
const TIMEOUT_MS = 15_000;
// Simple Earn pagina sus posiciones. Se leen como máximo 20 páginas de 100 (2000 posiciones).
const EARN_PAGE_SIZE = 100;
const EARN_MAX_PAGES = 20;

// Monedas estables que valen 1 USD.
export const STABLE_USD: ReadonlySet<string> = new Set(["USDT", "USDC", "FDUSD", "USDP", "DAI", "TUSD"]);

// Permisos que Lino rechaza. Con cualquiera en true, la clave no se guarda ni se sincroniza.
const FORBIDDEN_PERMISSIONS: ReadonlyArray<readonly [flag: string, label: string]> = [
  ["enableWithdrawals", "retiros"],
  ["enableInternalTransfer", "transferencias internas"],
  ["permitsUniversalTransfer", "transferencias universales"],
  ["enableMargin", "margin"],
  ["enableFutures", "futuros"],
  ["enableVanillaOptions", "opciones"],
  ["enableSpotAndMarginTrading", "trading spot y margin"],
  ["enablePortfolioMarginTrading", "portfolio margin"],
  ["enableFixApiTrade", "trading por FIX"],
];

export interface BinanceCredentials {
  apiKey: string;
  apiSecret: string;
}

// Firma el query string tal cual se envía. Cualquier cambio en el orden o el encoding rompe la firma.
export function signQuery(query: string, secret: string): string {
  return createHmac("sha256", secret).update(query).digest("hex");
}

// Revisa la respuesta de /sapi/v1/account/apiRestrictions. Devuelve el mensaje para el usuario si no pasa.
export function checkApiRestrictions(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) {
    throw new ProviderError("Respuesta inesperada de Binance al revisar los permisos de la API key.");
  }
  const flags = raw as Record<string, unknown>;

  const offending = FORBIDDEN_PERMISSIONS.filter(([flag]) => flags[flag] === true).map(([, label]) => label);
  if (offending.length > 0) {
    return `La API key tiene permisos que Lino no acepta: ${offending.join(", ")}. Crea una clave solo con Enable Reading.`;
  }
  if (flags["enableReading"] !== true) {
    return "La API key no tiene habilitada la lectura. En Binance marca Enable Reading.";
  }
  return null;
}

// El estado HTTP va antes que el código: 451 y 403 vienen de la red o del firewall, no de la clave.
// Binance responde 451 con {"code":0} desde IPs de EE. UU.; sin este mapeo el usuario vería "código 0".
function messageForCode(code: unknown, status: number): string {
  if (status === 451) {
    return "Binance bloqueó la solicitud porque salió desde una ubicación restringida (HTTP 451). No es un problema de tu API key.";
  }
  if (status === 403) {
    return "Binance rechazó la solicitud (HTTP 403). Puede ser un bloqueo de red o del firewall de Binance; intenta de nuevo más tarde.";
  }
  switch (code) {
    case -1022:
      return "La firma no coincide. Revisa que el secret sea el de esta API key.";
    case -2014:
      return "El formato de la API key no es válido.";
    case -2015:
      return "Binance rechazó la API key: revisa sus permisos y las restricciones de IP.";
    case -1021:
      return "El reloj de la solicitud quedó fuera de la ventana permitida. Intenta de nuevo.";
    case -1003:
      return "Binance limitó las solicitudes. Intenta más tarde.";
    default:
      return status === 429 || status === 418
        ? "Binance limitó las solicitudes. Intenta más tarde."
        : `Binance respondió con un error (código ${String(code ?? status)}).`;
  }
}

class BinanceHttpError extends ProviderError {
  constructor(readonly code: unknown, message: string) {
    super(message);
    this.name = "BinanceHttpError";
  }
}

// Llamada firmada. El URL con la firma nunca se registra ni aparece en los errores.
async function signedRequest(
  method: "GET" | "POST",
  path: string,
  params: Record<string, string>,
  creds: BinanceCredentials,
  deps: ProviderDeps,
): Promise<unknown> {
  const query = new URLSearchParams({ ...params, timestamp: String(Date.now()), recvWindow: String(RECV_WINDOW) }).toString();
  const url = `${API_BASE}${path}?${query}&signature=${signQuery(query, creds.apiSecret)}`;

  const doFetch = deps.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(url, {
      method,
      headers: { "X-MBX-APIKEY": creds.apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ProviderError("No pudimos conectar con Binance. Intenta de nuevo en un momento.", 502);
  }

  // Un cuerpo que no es JSON (por ejemplo, una página de bloqueo) no debe romper el mapeo del estado.
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = typeof body === "object" && body !== null ? (body as { code?: unknown }).code : undefined;
    throw new BinanceHttpError(code, messageForCode(code, response.status));
  }
  return body;
}

// Precios públicos en una sola llamada: símbolo → último precio.
async function fetchTickers(deps: ProviderDeps): Promise<Map<string, string>> {
  const doFetch = deps.fetch ?? fetch;
  for (const url of PRICE_URLS) {
    try {
      const response = await doFetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      // Un 451 (ubicación restringida) o cualquier error pasa al siguiente host.
      if (!response.ok) continue;
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) continue;
      const map = new Map<string, string>();
      for (const row of rows) {
        const { symbol, price } = row as { symbol?: unknown; price?: unknown };
        if (typeof symbol === "string" && typeof price === "string") map.set(symbol, price);
      }
      return map;
    } catch {
      // Se prueba el siguiente host.
    }
  }
  // Sin precios no se puede valorar: fallar evita que los saldos se vean como cero.
  throw new ProviderError("No pudimos leer los precios públicos de Binance. Intenta de nuevo.", 502);
}

// Precio en USD de un activo: directo contra USDT, luego USDC, luego vía BTC. Undefined si no hay.
export function usdPrice(asset: string, tickers: ReadonlyMap<string, string>): string | undefined {
  if (STABLE_USD.has(asset)) return "1";
  const direct = tickers.get(`${asset}USDT`) ?? tickers.get(`${asset}USDC`);
  if (direct !== undefined) return direct;

  const btcUsd = tickers.get("BTCUSDT");
  const viaBtc = tickers.get(`${asset}BTC`);
  if (asset !== "BTC" && viaBtc !== undefined && btcUsd !== undefined) {
    return toFixed(mul(dec(viaBtc), dec(btcUsd)), 10);
  }
  return undefined;
}

// Suma de cantidades por activo. Las billeteras se suman aquí, así que cada activo aparece una vez.
function addQuantity(map: Map<string, string>, asset: string, amount: string): void {
  const previous = map.get(asset);
  const next = previous === undefined ? dec(amount) : add(dec(previous), dec(amount));
  map.set(asset, toFixed(next, 10));
}

function nonZero(map: Map<string, string>): Map<string, string> {
  return new Map([...map].filter(([, qty]) => dec(qty).n !== 0n));
}

// Spot: /api/v3/account. Libre más bloqueado (órdenes abiertas) cuentan como del usuario.
function parseSpotBalances(raw: unknown): Map<string, string> {
  const balances = (raw as { balances?: unknown } | null)?.balances;
  if (!Array.isArray(balances)) throw new ProviderError("Respuesta inesperada de Binance al leer el saldo spot.", 502);

  const map = new Map<string, string>();
  for (const row of balances) {
    const { asset, free, locked } = row as { asset?: unknown; free?: unknown; locked?: unknown };
    if (typeof asset !== "string" || typeof free !== "string" || typeof locked !== "string") continue;
    addQuantity(map, asset, free);
    addQuantity(map, asset, locked);
  }
  return nonZero(map);
}

// Funding: /sapi/v3/asset/getUserAsset. Suma libre, bloqueado, congelado y en retiro: sigue siendo del usuario.
function parseFundingBalances(raw: unknown): Map<string, string> {
  if (!Array.isArray(raw)) throw new ProviderError("Respuesta inesperada de Binance al leer Funding.", 502);

  const map = new Map<string, string>();
  for (const row of raw) {
    const item = row as Record<string, unknown>;
    if (typeof item["asset"] !== "string") continue;
    for (const field of ["free", "locked", "freeze", "withdrawing"]) {
      const value = item[field];
      if (typeof value === "string") addQuantity(map, item["asset"], value);
    }
  }
  return nonZero(map);
}

// Earn: posiciones de Simple Earn (flexible y bloqueado), paginadas. Devuelve pares [activo, cantidad].
async function earnPositions(
  path: string,
  amountField: "totalAmount" | "amount",
  creds: BinanceCredentials,
  deps: ProviderDeps,
): Promise<Array<[string, string]>> {
  const found: Array<[string, string]> = [];
  for (let current = 1; current <= EARN_MAX_PAGES; current += 1) {
    const raw = await signedRequest("GET", path, { current: String(current), size: String(EARN_PAGE_SIZE) }, creds, deps);
    const rows = (raw as { rows?: unknown } | null)?.rows;
    if (!Array.isArray(rows)) throw new ProviderError("Respuesta inesperada de Binance al leer Simple Earn.", 502);

    for (const row of rows) {
      const item = row as Record<string, unknown>;
      const asset = item["asset"];
      const amount = item[amountField];
      if (typeof asset === "string" && typeof amount === "string") found.push([asset, amount]);
    }
    if (rows.length < EARN_PAGE_SIZE) return found;
  }
  throw new ProviderError("Simple Earn tiene más posiciones de las que Lino lee en una sincronización.", 502);
}

// Earn flexible (totalAmount incluye intereses) y bloqueado (amount es el principal). Ambos suman al activo.
async function fetchEarn(creds: BinanceCredentials, deps: ProviderDeps): Promise<Map<string, string>> {
  const flexible = await earnPositions("/sapi/v1/simple-earn/flexible/position", "totalAmount", creds, deps);
  const locked = await earnPositions("/sapi/v1/simple-earn/locked/position", "amount", creds, deps);
  const map = new Map<string, string>();
  for (const [asset, amount] of [...flexible, ...locked]) addQuantity(map, asset, amount);
  return nonZero(map);
}

async function fetchFunding(creds: BinanceCredentials, deps: ProviderDeps): Promise<Map<string, string>> {
  const raw = await signedRequest("POST", "/sapi/v3/asset/getUserAsset", { needBtcValuation: "false" }, creds, deps);
  return parseFundingBalances(raw);
}

// Funding y Earn son opcionales: si la clave no tiene permiso, la billetera se omite con un aviso.
// Cualquier otro error detiene la sincronización para no guardar un total incompleto por fallo técnico.
async function optionalWallet(
  label: string,
  warnings: string[],
  read: () => Promise<Map<string, string>>,
): Promise<Map<string, string> | null> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof BinanceHttpError && error.code === -2015)) throw error;
    warnings.push(`Binance no permitió leer ${label}. Su saldo no entra en esta sincronización.`);
    return null;
  }
}

function holdingsFrom(balances: ReadonlyMap<string, string>, tickers: ReadonlyMap<string, string>): SyncHoldingInput[] {
  return [...balances].map(([asset, quantity]) => {
    const price = usdPrice(asset, tickers) ?? null;
    return {
      assetSymbol: asset,
      quantity,
      currency: "USD",
      priceLocal: price,
      valueLocal: price === null ? null : toFixed(mul(dec(quantity), dec(price)), 4),
    };
  });
}

function sumValues(holdings: readonly SyncHoldingInput[]): string {
  const total = holdings.reduce((acc, holding) => (holding.valueLocal === null ? acc : add(acc, dec(holding.valueLocal))), dec("0"));
  return toFixed(total, 4);
}

function withoutPrice(holdings: readonly SyncHoldingInput[]): string[] {
  return holdings.filter((holding) => holding.valueLocal === null).map((holding) => holding.assetSymbol);
}

// Verifica la clave sin leer saldos. Al guardar, esto decide si la clave se acepta.
export async function verifyBinance(creds: BinanceCredentials, deps: ProviderDeps = {}): Promise<void> {
  const restrictions = await signedRequest("GET", "/sapi/v1/account/apiRestrictions", {}, creds, deps);
  const problem = checkApiRestrictions(restrictions);
  if (problem) throw new ProviderError(problem);
}

// Lee Spot, Funding y Earn y los suma por activo en una sola cuenta "Binance".
// Spot es obligatorio. Funding y Earn se leen si la clave tiene permiso.
export async function readBinance(creds: BinanceCredentials, deps: ProviderDeps = {}): Promise<ProviderSnapshot> {
  await verifyBinance(creds, deps);

  const spot = parseSpotBalances(await signedRequest("GET", "/api/v3/account", {}, creds, deps));
  const warnings: string[] = [];
  const funding = await optionalWallet("Funding", warnings, () => fetchFunding(creds, deps));
  const earn = await optionalWallet("Earn", warnings, () => fetchEarn(creds, deps));

  // Las billeteras que sí se leyeron se suman por activo. Cada activo queda una sola vez.
  const total = new Map<string, string>();
  for (const wallet of [spot, funding, earn]) {
    if (wallet === null) continue;
    for (const [asset, quantity] of wallet) addQuantity(total, asset, quantity);
  }
  const balances = nonZero(total);

  const tickers = await fetchTickers(deps);
  const holdings = holdingsFrom(balances, tickers);

  const unpriced = withoutPrice(holdings);
  if (unpriced.length > 0) {
    warnings.push(`Sin precio USD para ${unpriced.join(", ")}. Su valor queda vacío hasta que haya precio.`);
  }

  return {
    provider: "binance",
    root: {
      externalRef: "binance",
      name: "Binance",
      kind: "crypto",
      institution: "Binance",
      currency: "USD",
      ownBalance: sumValues(holdings),
      holdings,
    },
    accounts: [],
    unreadRefs: [],
    warnings,
  };
}
