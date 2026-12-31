import { abs, add, cmp, dec, mul, sub, toFixed } from "@lino/core";
import { childText, descendantsNamed, parseXml, type XmlNode } from "./xml";
import {
  defaultSleep,
  type ProviderDeps,
  ProviderError,
  type ProviderSnapshot,
  type SyncAccountInput,
  type SyncHoldingInput,
} from "./types";

// Texto recortado de un atributo Flex. Null si falta o está en blanco.
function attrText(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value.trim();
}

// Flex Web Service v3 de IBKR (solo descarga reportes; no opera ni mueve dinero).
// SendRequest devuelve un ReferenceCode; GetStatement entrega el reporte cuando está listo.

const SEND_URL = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest";
const GET_URL = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement";
const VERSION = "3";
const MAX_ATTEMPTS = 5;
const TIMEOUT_MS = 30_000;
// Códigos que significan "el reporte todavía se genera". Se reintenta.
const GENERATING = new Set(["1019", "1001", "1004"]);
// Diferencia tolerada entre posiciones + efectivo y el NAV del reporte, en moneda base.
const NAV_TOLERANCE = dec("1");

export interface IbkrCredentials {
  token: string;
  queryId: string;
}

// Traduce los códigos de error del Flex Web Service. Nunca incluye el token ni la URL.
export function flexErrorMessage(code: string | undefined): string {
  switch (code) {
    case "1012":
      return "El token de IBKR venció. Genera uno nuevo en Client Portal y guárdalo.";
    case "1015":
      return "El token de IBKR no es válido. Revísalo y vuelve a guardarlo.";
    case "1014":
      return "El Query ID no existe o no es una Flex Query válida. Revisa el número en Flex Queries.";
    case "1017":
      return "IBKR no reconoce la referencia del reporte. Intenta de nuevo.";
    case "1018":
      return "IBKR recibió demasiadas solicitudes con este token. Espera un minuto e intenta de nuevo.";
    case "1019":
    case "1001":
    case "1004":
      return "IBKR todavía genera el reporte. Intenta de nuevo en unos minutos.";
    default:
      return `IBKR rechazó la solicitud${code ? ` (código ${code})` : ""}.`;
  }
}

async function flexGet(url: string, params: Record<string, string>, deps: ProviderDeps): Promise<XmlNode> {
  const doFetch = deps.fetch ?? fetch;
  const query = new URLSearchParams({ ...params, v: VERSION }).toString();
  let response: Response;
  try {
    response = await doFetch(`${url}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new ProviderError("No pudimos conectar con IBKR. Intenta de nuevo en un momento.", 502);
  }
  if (!response.ok) throw new ProviderError(`IBKR respondió con un error HTTP ${response.status}.`, 502);

  try {
    return parseXml(await response.text());
  } catch {
    throw new ProviderError("IBKR devolvió un reporte que no pudimos leer.", 502);
  }
}

// Pide el reporte y devuelve el ReferenceCode y la URL de GetStatement.
async function sendRequest(creds: IbkrCredentials, deps: ProviderDeps): Promise<{ reference: string; url: string }> {
  const root = await flexGet(SEND_URL, { t: creds.token, q: creds.queryId }, deps);
  const status = childText(root, "Status");
  const reference = childText(root, "ReferenceCode");
  if (status !== "Success" || !reference) {
    throw new ProviderError(flexErrorMessage(childText(root, "ErrorCode")));
  }
  // La documentación muestra <url> en minúscula; se acepta cualquier capitalización.
  return { reference, url: childText(root, "Url") || GET_URL };
}

// Espera el reporte. Reintenta mientras IBKR lo genera, con esperas crecientes.
async function fetchStatement(creds: IbkrCredentials, deps: ProviderDeps): Promise<XmlNode> {
  const sleep = deps.sleep ?? defaultSleep;
  const { reference, url } = await sendRequest(creds, deps);

  for (let attempt = 1; ; attempt += 1) {
    const doc = await flexGet(url, { t: creds.token, q: reference }, deps);
    if (doc.name === "FlexQueryResponse") return doc;

    const code = childText(doc, "ErrorCode");
    if (doc.name !== "FlexStatementResponse" || !code) {
      throw new ProviderError("Respuesta inesperada de IBKR al entregar el reporte.", 502);
    }
    if (!GENERATING.has(code) || attempt >= MAX_ATTEMPTS) throw new ProviderError(flexErrorMessage(code));
    await sleep(attempt * 2000);
  }
}

// Número de un atributo Flex. Undefined si falta o no es decimal.
function num(node: XmlNode, attr: string): string | undefined {
  const value = node.attrs[attr];
  if (value === undefined || value.trim() === "") return undefined;
  try {
    dec(value);
    return value;
  } catch {
    return undefined;
  }
}

interface Accumulated {
  assetSymbol: string;
  quantity: string;
  currency: string;
  priceLocal: string | null;
  valueLocal: string | null;
  // Valor en moneda base de este renglón; null si falta el tipo de cambio.
  valueBase: string | null;
}

// Suma renglones del mismo activo. Los duplicados por lote ya se descartaron antes.
function mergeHolding(list: Accumulated[], next: Accumulated): void {
  const current = list.find((item) => item.assetSymbol === next.assetSymbol && item.currency === next.currency);
  if (!current) {
    list.push(next);
    return;
  }
  current.quantity = toFixed(add(dec(current.quantity), dec(next.quantity)), 10);
  current.valueLocal = sumNullable(current.valueLocal, next.valueLocal);
  current.valueBase = sumNullable(current.valueBase, next.valueBase);
  current.priceLocal = next.priceLocal ?? current.priceLocal;
}

function sumNullable(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null;
  return toFixed(add(dec(a), dec(b)), 4);
}

// Un mismo ticker en dos monedas (p. ej. una acción listada en USD y en CAD) necesita nombres distintos
// para cumplir la unicidad por cuenta y activo. Solo se renombran esos casos.
function uniqueSymbols(items: Accumulated[]): Accumulated[] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.assetSymbol, (counts.get(item.assetSymbol) ?? 0) + 1);
  return items.map((item) =>
    (counts.get(item.assetSymbol) ?? 0) > 1 && !item.assetSymbol.startsWith("CASH:")
      ? { ...item, assetSymbol: `${item.assetSymbol}.${item.currency}` }
      : item,
  );
}

function toHolding(item: Accumulated): SyncHoldingInput {
  return {
    assetSymbol: item.assetSymbol,
    quantity: item.quantity,
    currency: item.currency as SyncHoldingInput["currency"],
    priceLocal: item.priceLocal,
    valueLocal: item.valueLocal,
  };
}

// Convierte una cuenta de <FlexStatement> en un portafolio de Lino con sus holdings.
// El nombre sale de accountAlias; si no viene, de name; si tampoco, "IBKR <accountId>".
function parseStatement(statement: XmlNode, warnings: string[]): SyncAccountInput | null {
  const accountId = statement.attrs["accountId"];
  if (!accountId) {
    warnings.push("Un FlexStatement no trae accountId. Se omitió.");
    return null;
  }

  const info = descendantsNamed(statement, "AccountInformation")[0];
  const baseCurrency = info?.attrs["currency"];
  if (!baseCurrency || !/^[A-Z]{3}$/.test(baseCurrency)) {
    warnings.push(`No pudimos leer la moneda base de la cuenta ${accountId}. Se omitió.`);
    return null;
  }

  const holdings: Accumulated[] = [];
  // Solo renglones de resumen. Los de lote repiten posiciones que ya suman.
  for (const position of descendantsNamed(statement, "OpenPosition")) {
    if (position.attrs["levelOfDetail"] === "LOT") continue;
    const symbol = position.attrs["symbol"];
    const quantity = num(position, "position");
    const currency = position.attrs["currency"];
    if (!symbol || quantity === undefined || !currency) continue;

    const markPrice = num(position, "markPrice") ?? null;
    const positionValue = num(position, "positionValue") ?? (markPrice === null ? null : toFixed(mul(dec(quantity), dec(markPrice)), 4));
    const fx = num(position, "fxRateToBase") ?? null;
    mergeHolding(holdings, {
      assetSymbol: symbol,
      quantity,
      currency,
      priceLocal: markPrice,
      valueLocal: positionValue,
      valueBase: positionValue !== null && fx !== null ? toFixed(mul(dec(positionValue), dec(fx)), 4) : null,
    });
  }

  // El renglón BASE_SUMMARY ya trae el efectivo total en moneda base. Si no existe, se suma por moneda.
  const cashRows = descendantsNamed(statement, "CashReportCurrency");
  const baseSummary = cashRows.find((row) => row.attrs["currency"] === "BASE_SUMMARY");
  for (const row of cashRows) {
    if (row.attrs["currency"] === "BASE_SUMMARY") continue;
    const ending = num(row, "endingCash");
    const currency = row.attrs["currency"];
    if (ending === undefined || !currency || dec(ending).n === 0n) continue;
    const fx = num(row, "fxRateToBase") ?? null;
    mergeHolding(holdings, {
      assetSymbol: `CASH:${currency}`,
      quantity: ending,
      currency,
      priceLocal: null,
      valueLocal: ending,
      valueBase: fx === null ? null : toFixed(mul(dec(ending), dec(fx)), 4),
    });
  }

  const summaryCash = baseSummary ? num(baseSummary, "endingCash") : undefined;
  const cashInBase = summaryCash ?? sumBaseCash(holdings);
  const positionsBase = sumBaseNullable(holdings.filter((item) => !item.assetSymbol.startsWith("CASH:")));
  if (cashInBase === null || positionsBase === null) {
    warnings.push(`La cuenta ${accountId} tiene renglones sin tipo de cambio a base. Su saldo queda incompleto.`);
  }
  const ownBalance = toFixed(add(dec(cashInBase ?? "0"), dec(positionsBase ?? "0")), 4);

  // Contraste con el NAV del reporte, si viene. Solo avisa: tolerancia de 1 o 1 % del NAV, lo que sea mayor.
  const nav = navTotal(statement);
  if (nav !== undefined && cashInBase !== null && positionsBase !== null) {
    const navDec = dec(nav);
    const onePercent = mul(abs(navDec), dec("0.01"));
    const tolerance = cmp(onePercent, NAV_TOLERANCE) > 0 ? onePercent : NAV_TOLERANCE;
    if (cmp(abs(sub(dec(ownBalance), navDec)), tolerance) > 0) {
      warnings.push(`El saldo de la cuenta ${accountId} no cuadra con el NAV del reporte. Revisa intereses o devengos.`);
    }
  }

  const alias = attrText(info?.attrs["accountAlias"]);
  const name = attrText(info?.attrs["name"]);
  return {
    externalRef: `ibkr:${accountId}`,
    name: alias ?? name ?? `IBKR ${accountId}`,
    alias,
    model: attrText(info?.attrs["model"]),
    kind: "portfolio",
    institution: "Interactive Brokers",
    currency: baseCurrency as SyncAccountInput["currency"],
    ownBalance,
    holdings: uniqueSymbols(holdings).map(toHolding),
  };
}

function sumBaseCash(items: Accumulated[]): string | null {
  return sumBaseNullable(items.filter((item) => item.assetSymbol.startsWith("CASH:")));
}

function sumBaseNullable(items: Accumulated[]): string | null {
  let total = dec("0");
  for (const item of items) {
    if (item.valueBase === null) return null;
    total = add(total, dec(item.valueBase));
  }
  return toFixed(total, 4);
}

// Último NAV del reporte en moneda base, si el reporte lo incluye.
function navTotal(statement: XmlNode): string | undefined {
  const rows = descendantsNamed(statement, "EquitySummaryByReportDateInBase");
  const last = rows[rows.length - 1];
  return last ? num(last, "total") : undefined;
}

// Lee el reporte de Flex y lo convierte en una foto de cuentas. Valida que haya cuentas.
export async function readIbkr(creds: IbkrCredentials, deps: ProviderDeps = {}): Promise<ProviderSnapshot> {
  const doc = await fetchStatement(creds, deps);
  const statements = descendantsNamed(doc, "FlexStatement");
  if (statements.length === 0) {
    // Un reporte sin cuentas no puede servir de base: archivaría todo lo sincronizado.
    throw new ProviderError("El reporte de IBKR no trae cuentas. Revisa que la Flex Query incluya las cuentas.");
  }

  const warnings: string[] = [];
  const accounts: SyncAccountInput[] = [];
  const unreadRefs: string[] = [];
  for (const statement of statements) {
    const account = parseStatement(statement, warnings);
    if (account) accounts.push(account);
    else if (statement.attrs["accountId"]) unreadRefs.push(`ibkr:${statement.attrs["accountId"]}`);
  }
  if (accounts.length === 0) {
    throw new ProviderError("No pudimos leer ninguna cuenta del reporte de IBKR. Revisa la Flex Query.");
  }

  return {
    provider: "ibkr",
    // La raíz solo agrupa: el saldo vive en cada portafolio.
    root: {
      externalRef: "ibkr",
      name: "IBKR",
      kind: "broker",
      institution: "Interactive Brokers",
      currency: "USD",
      ownBalance: "0",
      holdings: [],
    },
    accounts,
    unreadRefs,
    warnings,
  };
}

// Prueba el token y el Query ID sin leer el reporte completo: basta SendRequest para validarlos.
export async function verifyIbkr(creds: IbkrCredentials, deps: ProviderDeps = {}): Promise<void> {
  await sendRequest(creds, deps);
}
