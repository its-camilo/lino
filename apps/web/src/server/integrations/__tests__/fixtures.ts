// Respuestas simuladas de Binance e IBKR. Siguen el formato de sus APIs públicas.
// Son datos sintéticos: ninguna clave, saldo ni cuenta es real.

export const READ_ONLY_RESTRICTIONS = {
  ipRestrict: false,
  createTime: 1_700_000_000_000,
  enableReading: true,
  enableWithdrawals: false,
  enableInternalTransfer: false,
  permitsUniversalTransfer: false,
  enableVanillaOptions: false,
  enableFixApiTrade: false,
  enableFixReadOnly: false,
  enableFutures: false,
  enableMargin: false,
  enableSpotAndMarginTrading: false,
  enablePortfolioMarginTrading: false,
};

export const SYNTHETIC_TICKERS = [
  { symbol: "BTCUSDT", price: "60000.00000000" },
  { symbol: "BNBUSDT", price: "600.00000000" },
  { symbol: "ALTBTC", price: "0.00001000" },
  { symbol: "ETHUSDC", price: "3000.00000000" },
];

export const SYNTHETIC_SPOT = [
  { asset: "BTC", free: "0.50000000", locked: "0.50000000" },
  { asset: "ETH", free: "0.00000000", locked: "0.00000000" },
  { asset: "USDT", free: "100.00000000", locked: "0.00000000" },
  { asset: "ALT", free: "1000.00000000", locked: "0.00000000" },
  { asset: "NOPRICE", free: "10.00000000", locked: "0.00000000" },
];

export const SYNTHETIC_FUNDING = [
  { asset: "BNB", free: "1.00000000", locked: "0.00000000", freeze: "0.00000000", withdrawing: "0.00000000" },
  { asset: "USDC", free: "50.00000000", locked: "0.00000000", freeze: "0.00000000", withdrawing: "0.00000000" },
];

// Posiciones de Simple Earn. Flexible usa totalAmount y bloqueado usa amount.
export const SYNTHETIC_EARN = {
  flexible: [{ asset: "ETH", totalAmount: "0.50000000" }],
  locked: [{ asset: "BTC", amount: "0.10000000" }],
};

// Precios para la cuenta de billeteras. NUUSDT existe pero está inactivo ("0"). No hay VOOUSDT.
export const WALLET_TICKERS = [
  { symbol: "QQQBUSDT", price: "500.00000000" },
  { symbol: "TQQQBUSDT", price: "50.00000000" },
  { symbol: "BTCUSDT", price: "50000.00000000" },
  { symbol: "SUSDT", price: "0.02000000" },
  { symbol: "ESPUSDT", price: "0.05000000" },
  { symbol: "NUUSDT", price: "0.00000000" },
];

export interface SyntheticWalletRow {
  asset: string;
  free: string;
  locked?: string;
  freeze?: string;
  withdrawing?: string;
  // Valor en USDT de la fila (quoteAsset=USDT).
  btcValuation?: string;
}

export interface SyntheticWallet {
  walletName: string;
  assetBalances: SyntheticWalletRow[];
}

// Cuenta con la forma de la cuenta real de referencia: QQQB en Spot y Funding, acciones EQ_, polvo,
// Futures con USDT, Earn con BTC, S y ESP, y LD* ausentes. Las cantidades son inventadas.
export const SYNTHETIC_WALLETS: SyntheticWallet[] = [
  {
    walletName: "Spot",
    assetBalances: [
      { asset: "TQQQB", free: "0.20000000", locked: "0.00000000", btcValuation: "10.00000000" },
      { asset: "QQQB", free: "0.10000000", locked: "0.00000000", btcValuation: "50.00000000" },
      { asset: "USDC", free: "0.00000001", locked: "0.00000000", btcValuation: "0.00000001" },
    ],
  },
  {
    walletName: "Funding",
    assetBalances: [
      { asset: "QQQB", free: "0.30000000", btcValuation: "150.00000000" },
      { asset: "EQ_NU", free: "9.00000000", btcValuation: "100.00000000" },
      { asset: "EQ_VOO", free: "0.10000000", btcValuation: "60.00000000" },
      { asset: "EQ_BE", free: "0.00000001", btcValuation: "0.00000001" },
      { asset: "USDC", free: "0.01000000", btcValuation: "0.01000000" },
    ],
  },
  {
    walletName: "USDⓈ-M Futures",
    assetBalances: [{ asset: "USDT", free: "6.50000000", btcValuation: "6.50000000" }],
  },
  {
    walletName: "Earn",
    assetBalances: [
      { asset: "BTC", free: "0.01000000", btcValuation: "500.00000000" },
      { asset: "S", free: "10.00000000", btcValuation: "0.20000000" },
      { asset: "ESP", free: "5.00000000", btcValuation: "0.25000000" },
      { asset: "USDT", free: "0.00000001", btcValuation: "0.00000001" },
      { asset: "USDC", free: "0.00000001", btcValuation: "0.00000001" },
    ],
  },
  { walletName: "Cross Margin", assetBalances: [] },
  { walletName: "COIN-M Futures", assetBalances: [] },
];

export interface SyntheticBinanceKey {
  restrictions: Record<string, unknown>;
  // Respuesta de wallet/balance. "denied" simula -2015. "sin-assetBalances" simula una forma sin detalle.
  wallet?: "denied" | "sin-assetBalances" | SyntheticWallet[];
  spot?: Array<{ asset: string; free: string; locked: string }>;
  // "denied" simula que la clave no tiene permiso para Funding (-2015).
  funding?: "denied" | Array<{ asset: string; free: string; locked: string; freeze: string; withdrawing: string }>;
  // "denied" simula que la clave no tiene permiso para Simple Earn (-2015).
  earn?: "denied" | typeof SYNTHETIC_EARN;
}

// Un statement Flex de dos cuentas: una con posiciones en USD y EUR y efectivo, otra solo con efectivo.
// Cifras cuadradas: NAV de la primera cuenta = 10700 en base USD.
// La primera cuenta trae accountAlias y model; la segunda, solo accountId (sin alias ni name).
export const SYNTHETIC_FLEX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="Lino sintetico" type="AF">
  <FlexStatements count="2">
    <FlexStatement accountId="U1000001" fromDate="2026-12-01" toDate="2026-12-30" period="LastBusinessDay" whenGenerated="2026-12-30;20:00:00">
      <AccountInformation accountId="U1000001" currency="USD" accountAlias="Largo plazo" model="Modelo sintetico" name="Cuenta &amp; prueba"/>
      <EquitySummaryInBase>
        <EquitySummaryByReportDateInBase reportDate="2026-12-30" total="10700.00" cash="8150"/>
      </EquitySummaryInBase>
      <OpenPositions>
        <OpenPosition accountId="U1000001" currency="USD" assetCategory="STK" symbol="AAPL" levelOfDetail="SUMMARY" position="10" markPrice="200" positionValue="2000" fxRateToBase="1"/>
        <OpenPosition accountId="U1000001" currency="USD" assetCategory="STK" symbol="AAPL" levelOfDetail="LOT" position="10" markPrice="200" positionValue="2000" fxRateToBase="1"/>
        <OpenPosition accountId="U1000001" currency="EUR" assetCategory="STK" symbol="SAP" levelOfDetail="SUMMARY" position="5" markPrice="100" positionValue="500" fxRateToBase="1.1"/>
      </OpenPositions>
      <CashReport>
        <CashReportCurrency accountId="U1000001" currency="BASE_SUMMARY" endingCash="8150" fxRateToBase="1"/>
        <CashReportCurrency accountId="U1000001" currency="USD" endingCash="8000" fxRateToBase="1"/>
        <CashReportCurrency accountId="U1000001" currency="EUR" endingCash="0" fxRateToBase="1.1"/>
      </CashReport>
    </FlexStatement>
    <FlexStatement accountId="U1000002" fromDate="2026-12-01" toDate="2026-12-30" period="LastBusinessDay" whenGenerated="2026-12-30;20:00:00">
      <AccountInformation accountId="U1000002" currency="USD"/>
      <OpenPositions/>
      <CashReport>
        <CashReportCurrency accountId="U1000002" currency="USD" endingCash="500" fxRateToBase="1"/>
      </CashReport>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`;

export function flexStatusXml(status: "Success" | "Fail" | "Warn", extra: string): string {
  return `<FlexStatementResponse timestamp="30 December, 2026"><Status>${status}</Status>${extra}</FlexStatementResponse>`;
}

export function flexErrorXml(code: string, message: string): string {
  return flexStatusXml("Fail", `<ErrorCode>${code}</ErrorCode><ErrorMessage>${message}</ErrorMessage>`);
}

export const FLEX_REFERENCE_XML = flexStatusXml(
  "Success",
  "<ReferenceCode>7729029235</ReferenceCode><url>https://gdcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.GetStatement</url>",
);

export interface FakeOptions {
  binance?: Record<string, SyntheticBinanceKey>;
  // Respuestas de GetStatement en orden. Si se agota, repite la última.
  ibkrStatements?: string[];
  ibkrSendXml?: string;
  // Si true, el endpoint de precios públicos responde 500.
  pricesDown?: boolean;
  // Precios públicos de la prueba. Por defecto, SYNTHETIC_TICKERS.
  tickers?: Array<{ symbol: string; price: string }>;
}

export interface FakeFetch {
  (input: string | URL | Request, init?: RequestInit): Promise<Response>;
  // query: parámetros de la llamada sin signature, timestamp ni recvWindow.
  calls: Array<{ url: string; method: string; apiKey?: string; query: Record<string, string> }>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function xml(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/xml" } });
}

// fetch falso que enruta por host y ruta. Registra cada llamada sin los secretos.
export function createFakeFetch(options: FakeOptions): FakeFetch {
  const calls: FakeFetch["calls"] = [];
  const statements = [...(options.ibkrStatements ?? [SYNTHETIC_FLEX_XML])];

  const fake = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const apiKey = headers.get("X-MBX-APIKEY") ?? undefined;
    const query = Object.fromEntries([...url.searchParams].filter(([key]) => !["signature", "timestamp", "recvWindow"].includes(key)));
    calls.push({ url: `${url.origin}${url.pathname}`, method, query, ...(apiKey ? { apiKey } : {}) });

    if (url.hostname === "api.binance.com" || url.hostname === "data-api.binance.vision") {
      if (options.pricesDown && url.pathname === "/api/v3/ticker/price") return json({ code: -1001, msg: "Internal error" }, 500);
      return binanceRoute(url, apiKey, options);
    }

    // IBKR devuelve en <url> el host de GetStatement (gdcdyn), así que se reconoce por ruta.
    if (url.hostname.endsWith("interactivebrokers.com")) {
      if (url.pathname.endsWith("/SendRequest")) return xml(options.ibkrSendXml ?? FLEX_REFERENCE_XML);
      if (url.pathname.includes("GetStatement")) {
        const next = statements.length > 1 ? statements.shift() : statements[0];
        return xml(next ?? SYNTHETIC_FLEX_XML);
      }
    }

    return json({ msg: `Ruta no simulada: ${url.pathname}` }, 404);
  }) as FakeFetch;
  fake.calls = calls;
  return fake;
}

function binanceRoute(url: URL, apiKey: string | undefined, options: FakeOptions): Response {
  // Precios públicos: no llevan firma ni clave.
  if (url.pathname === "/api/v3/ticker/price") return json(options.tickers ?? SYNTHETIC_TICKERS);

  const key = apiKey ? options.binance?.[apiKey] : undefined;
  if (!key) return json({ code: -2015, msg: "Invalid API-key, IP, or permissions for action." }, 401);

  if (url.pathname === "/sapi/v1/account/apiRestrictions") return json(key.restrictions);
  if (url.pathname === "/sapi/v1/asset/wallet/balance") {
    if (key.wallet === "denied") return json({ code: -2015, msg: "Invalid API-key, IP, or permissions for action." }, 400);
    if (key.wallet === "sin-assetBalances") return json([{ walletName: "Spot", activate: true, balance: "1.00000000" }]);
    return json(key.wallet ?? SYNTHETIC_WALLETS);
  }
  if (url.pathname === "/api/v3/account") return json({ balances: key.spot ?? SYNTHETIC_SPOT });
  if (url.pathname === "/sapi/v1/asset/get-funding-asset") {
    if (key.funding === "denied") return json({ code: -2015, msg: "Invalid API-key, IP, or permissions for action." }, 400);
    return json(key.funding ?? SYNTHETIC_FUNDING);
  }
  if (url.pathname === "/sapi/v1/simple-earn/flexible/position" || url.pathname === "/sapi/v1/simple-earn/locked/position") {
    if (key.earn === "denied") return json({ code: -2015, msg: "Invalid API-key, IP, or permissions for action." }, 400);
    const earn = key.earn ?? SYNTHETIC_EARN;
    const rows: Array<Record<string, string>> = url.pathname.includes("flexible") ? earn.flexible : earn.locked;
    return json(paginate(rows, url));
  }
  return json({ msg: "Ruta no simulada" }, 404);
}

// Paginación de Simple Earn: current empieza en 1 y size es el tamaño de página, como en la API real.
function paginate<T>(rows: readonly T[], url: URL): { total: number; rows: T[] } {
  const size = Number(url.searchParams.get("size") ?? "10");
  const current = Number(url.searchParams.get("current") ?? "1");
  return { total: rows.length, rows: rows.slice((current - 1) * size, current * size) };
}
