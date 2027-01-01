import { createHmac } from "node:crypto";
import { add, cmp, dec, div, isZero, mul, toFixed, type Dec } from "@lino/core";
import { type ProviderDeps, ProviderError, type ProviderSnapshot, type SyncHoldingInput } from "./types";

// Lectura de Binance con REST directo y clave de solo lectura (spec 7.1).
// Solo se usan endpoints GET o de consulta firmada. Lino nunca opera ni retira.
// Firma: HMAC-SHA256 hex del query string completo, con el parámetro signature al final.
//
// Una sola cuenta de Lino ("Binance") con un holding por activo.
// Fuente principal: /sapi/v1/asset/wallet/balance (todas las billeteras, con valor en USDT por fila).
// Respaldo, si esa lectura no tiene permiso o no trae assetBalances: /api/v3/account (Spot),
// /sapi/v1/asset/get-funding-asset (Funding) y Simple Earn. USDⓈ-M Futures no entra en el respaldo.
// Los nombres de campo de Simple Earn no se pudieron verificar en la documentación: confirmarlos con una clave real.

const API_BASE = "https://api.binance.com";
const PRICE_URLS = [`${API_BASE}/api/v3/ticker/price`, "https://data-api.binance.vision/api/v3/ticker/price"];
const RECV_WINDOW = 5000;
const TIMEOUT_MS = 15_000;
const WALLET_BALANCE_PATH = "/sapi/v1/asset/wallet/balance";
const FUNDING_PATH = "/sapi/v1/asset/get-funding-asset";
const EARN_WALLET = "Earn";
const PERMISSION_CODE = -2015;
// Simple Earn pagina sus posiciones. Se leen como máximo 20 páginas de 100 (2000 posiciones).
const EARN_PAGE_SIZE = 100;
const EARN_MAX_PAGES = 20;
// Cantidades iguales o menores a esto son polvo y no se guardan.
const DUST = dec("0.000001");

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

// Cantidad total de un activo y su valor en USDT según Binance. Valor null si alguna fila no lo trae.
interface Position {
  quantity: Dec;
  valuation: Dec | null;
}
type Holdings = Map<string, Position>;

// Una fila de una billetera. Valuation es el btcValuation de la fila con quoteAsset=USDT.
interface WalletRow {
  asset: string;
  quantity: Dec;
  valuation: Dec | null;
}
interface WalletBalance {
  name: string;
  rows: WalletRow[];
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
    case PERMISSION_CODE:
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

function isPermissionError(error: unknown): boolean {
  return error instanceof BinanceHttpError && error.code === PERMISSION_CODE;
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

// Precio público usable. Binance devuelve "0" en pares inactivos, y eso cuenta como sin precio.
function listedPrice(symbol: string, tickers: ReadonlyMap<string, string>): string | undefined {
  const price = tickers.get(symbol);
  return price !== undefined && !isZero(dec(price)) ? price : undefined;
}

// Precio en USD de un activo: directo contra USDT, luego USDC, luego vía BTC. Undefined si no hay.
export function usdPrice(asset: string, tickers: ReadonlyMap<string, string>): string | undefined {
  if (STABLE_USD.has(asset)) return "1";
  const direct = listedPrice(`${asset}USDT`, tickers) ?? listedPrice(`${asset}USDC`, tickers);
  if (direct !== undefined) return direct;

  const btcUsd = listedPrice("BTCUSDT", tickers);
  const viaBtc = listedPrice(`${asset}BTC`, tickers);
  if (asset !== "BTC" && viaBtc !== undefined && btcUsd !== undefined) {
    return toFixed(mul(dec(viaBtc), dec(btcUsd)), 10);
  }
  return undefined;
}

// LD* puede ser el recibo de Simple Earn en Spot (LDBTC → BTC), pero también un token real como LDO (Lido DAO).
// Estos símbolos nunca son recibos de Earn.
const NOT_EARN_RECEIPT: ReadonlySet<string> = new Set(["LDO"]);

function ldBase(asset: string): string | null {
  return asset.length > 2 && asset.startsWith("LD") ? asset.slice(2) : null;
}

// Las acciones de EE. UU. vienen como EQ_<ticker> (EQ_NU → NU).
function normalizeSymbol(asset: string): string {
  return asset.startsWith("EQ_") ? asset.slice(3) : asset;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

// Suma los campos de cantidad que existan en la fila. Un campo ausente cuenta como cero.
function sumFields(row: Record<string, unknown>, fields: readonly string[]): Dec {
  return fields.reduce((acc, field) => {
    const value = row[field];
    return typeof value === "string" ? add(acc, dec(value)) : acc;
  }, dec("0"));
}

// Suma una fila a su activo. Una fila de polvo se descarta antes de sumar. Sin valoración, el total tampoco la tiene.
function addPosition(map: Holdings, asset: string, amount: Dec, valuation: Dec | null): void {
  if (cmp(amount, DUST) <= 0) return;
  const previous = map.get(asset);
  if (previous === undefined) {
    map.set(asset, { quantity: amount, valuation });
    return;
  }
  map.set(asset, {
    quantity: add(previous.quantity, amount),
    valuation: previous.valuation === null || valuation === null ? null : add(previous.valuation, valuation),
  });
}

// Fuente principal. Devuelve null si la respuesta no trae assetBalances, para usar el respaldo.
function parseWalletBalance(raw: unknown): WalletBalance[] | null {
  if (!Array.isArray(raw)) return null;

  const wallets: WalletBalance[] = [];
  for (const wallet of raw) {
    const item = asRecord(wallet);
    const assetBalances = item?.["assetBalances"];
    if (item === null || !Array.isArray(assetBalances)) return null;

    const rows: WalletRow[] = [];
    for (const row of assetBalances) {
      const fields = asRecord(row);
      const asset = fields?.["asset"];
      if (fields === null || typeof asset !== "string") continue;
      const valuation = fields["btcValuation"];
      rows.push({
        asset,
        quantity: sumFields(fields, ["free", "locked", "freeze", "withdrawing"]),
        valuation: typeof valuation === "string" ? dec(valuation) : null,
      });
    }
    const name = item["walletName"];
    wallets.push({ name: typeof name === "string" ? name : "", rows });
  }
  return wallets;
}

// Null si Binance niega el permiso. Cualquier otro error detiene la sincronización.
async function readWalletBalance(creds: BinanceCredentials, deps: ProviderDeps): Promise<WalletBalance[] | null> {
  let raw: unknown;
  try {
    raw = await signedRequest("GET", WALLET_BALANCE_PATH, { quoteAsset: "USDT", needBalanceDetail: "true" }, creds, deps);
  } catch (error) {
    if (isPermissionError(error)) return null;
    throw error;
  }
  return parseWalletBalance(raw);
}

function earnAssetsOf(wallets: readonly WalletBalance[]): Set<string> {
  const assets = new Set<string>();
  for (const wallet of wallets) {
    if (wallet.name === EARN_WALLET) for (const row of wallet.rows) assets.add(row.asset);
  }
  return assets;
}

// Suma todas las billeteras por activo. Un LD* de Spot se omite solo si Earn trae su activo base;
// si no, conserva su símbolo.
function holdingsFromWallets(wallets: readonly WalletBalance[]): Holdings {
  const earnAssets = earnAssetsOf(wallets);

  const holdings: Holdings = new Map();
  for (const wallet of wallets) {
    for (const row of wallet.rows) {
      const base = ldBase(row.asset);
      // Earn ya cuenta ese activo; su LD* en Spot sería el mismo saldo otra vez.
      if (base !== null && earnAssets.has(base)) continue;
      addPosition(holdings, normalizeSymbol(row.asset), row.quantity, row.valuation);
    }
  }
  return holdings;
}

// Respaldo, Spot: /api/v3/account. earnAssets son los activos leídos en Earn, o null si Earn no se leyó.
// Con Earn leído, un LD* se omite solo si su base está en Earn. Sin Earn leído, se asume que LD* es
// recibo y se usa el activo base, salvo los símbolos de NOT_EARN_RECEIPT.
function parseSpotBalances(raw: unknown, earnAssets: ReadonlySet<string> | null): Holdings {
  const balances = (raw as { balances?: unknown } | null)?.balances;
  if (!Array.isArray(balances)) throw new ProviderError("Respuesta inesperada de Binance al leer el saldo spot.", 502);

  const map: Holdings = new Map();
  for (const row of balances) {
    const item = asRecord(row);
    const asset = item?.["asset"];
    if (item === null || typeof asset !== "string") continue;

    let symbol = normalizeSymbol(asset);
    const base = ldBase(asset);
    if (base !== null) {
      if (earnAssets !== null) {
        if (earnAssets.has(base)) continue;
      } else if (!NOT_EARN_RECEIPT.has(asset)) {
        symbol = base;
      }
    }
    addPosition(map, symbol, sumFields(item, ["free", "locked"]), null);
  }
  return map;
}

// Respaldo, Funding: /sapi/v1/asset/get-funding-asset. Sin valoración en USDT; el precio sale de los tickers.
async function fetchFunding(creds: BinanceCredentials, deps: ProviderDeps): Promise<Holdings> {
  const raw = await signedRequest("POST", FUNDING_PATH, { needBtcValuation: "false" }, creds, deps);
  if (!Array.isArray(raw)) throw new ProviderError("Respuesta inesperada de Binance al leer Funding.", 502);

  const map: Holdings = new Map();
  for (const row of raw) {
    const item = asRecord(row);
    const asset = item?.["asset"];
    if (item === null || typeof asset !== "string") continue;
    addPosition(map, normalizeSymbol(asset), sumFields(item, ["free", "locked", "freeze", "withdrawing"]), null);
  }
  return map;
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
async function fetchEarn(creds: BinanceCredentials, deps: ProviderDeps): Promise<Holdings> {
  const flexible = await earnPositions("/sapi/v1/simple-earn/flexible/position", "totalAmount", creds, deps);
  const locked = await earnPositions("/sapi/v1/simple-earn/locked/position", "amount", creds, deps);
  const map: Holdings = new Map();
  for (const [asset, amount] of [...flexible, ...locked]) addPosition(map, asset, dec(amount), null);
  return map;
}

// Funding y Earn son opcionales: si la clave no tiene permiso, la billetera se omite con un aviso.
// Cualquier otro error detiene la sincronización para no guardar un total incompleto por fallo técnico.
async function optionalWallet<T>(label: string, warnings: string[], read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (!isPermissionError(error)) throw error;
    warnings.push(`Binance no permitió leer ${label}. Su saldo no entra en esta sincronización.`);
    return null;
  }
}

// Respaldo completo: Earn primero, porque decide qué hacer con los LD* de Spot.
async function readFallback(creds: BinanceCredentials, deps: ProviderDeps, warnings: string[]): Promise<Holdings> {
  warnings.push(
    "No se pudo leer el saldo por billetera y se usó la lectura de respaldo. USDⓈ-M Futures no se leyó y su saldo no entra en esta sincronización.",
  );
  const earn = await optionalWallet("Earn", warnings, () => fetchEarn(creds, deps));
  const spotRaw = await signedRequest("GET", "/api/v3/account", {}, creds, deps);
  const spot = parseSpotBalances(spotRaw, earn === null ? null : new Set(earn.keys()));
  const funding = await optionalWallet("Funding", warnings, () => fetchFunding(creds, deps));

  const total: Holdings = new Map();
  for (const wallet of [spot, funding, earn]) {
    if (wallet === null) continue;
    for (const [asset, position] of wallet) addPosition(total, asset, position.quantity, position.valuation);
  }
  return total;
}

// Precio y valor en USD de un activo. Orden: ticker público, luego el valor que da Binance en USDT.
function holdingsFrom(positions: ReadonlyMap<string, Position>, tickers: ReadonlyMap<string, string>): SyncHoldingInput[] {
  return [...positions].map(([asset, position]) => {
    const ticker = usdPrice(asset, tickers);
    const base = { assetSymbol: asset, quantity: toFixed(position.quantity, 10), currency: "USD" as const };

    if (ticker !== undefined) {
      return { ...base, priceLocal: ticker, valueLocal: toFixed(mul(position.quantity, dec(ticker)), 4) };
    }
    if (position.valuation !== null) {
      return {
        ...base,
        priceLocal: toFixed(div(position.valuation, position.quantity, 10), 10),
        valueLocal: toFixed(position.valuation, 4),
      };
    }
    return { ...base, priceLocal: null, valueLocal: null };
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

// Lee los saldos de todas las billeteras y los suma por activo en una sola cuenta "Binance".
// Si la lectura por billetera no está disponible, usa el respaldo.
export async function readBinance(creds: BinanceCredentials, deps: ProviderDeps = {}): Promise<ProviderSnapshot> {
  await verifyBinance(creds, deps);

  const warnings: string[] = [];
  const wallets = await readWalletBalance(creds, deps);
  const positions = wallets === null ? await readFallback(creds, deps, warnings) : holdingsFromWallets(wallets);

  const tickers = await fetchTickers(deps);
  const holdings = holdingsFrom(positions, tickers);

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
