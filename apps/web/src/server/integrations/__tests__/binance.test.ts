import { afterEach, describe, expect, it, vi } from "vitest";
import { checkApiRestrictions, readBinance, signQuery, usdPrice, verifyBinance } from "../binance";
import { ProviderError } from "../types";
import {
  createFakeFetch,
  READ_ONLY_RESTRICTIONS,
  SYNTHETIC_SPOT,
  SYNTHETIC_TICKERS,
  SYNTHETIC_WALLETS,
  WALLET_TICKERS,
  type SyntheticBinanceKey,
  type SyntheticWallet,
} from "./fixtures";

const KEY = "clave-sintetica-0001";
const CREDS = { apiKey: KEY, apiSecret: "secreto-sintetico-0001" };
const WALLET_PATH = "https://api.binance.com/sapi/v1/asset/wallet/balance";
const FUNDING_PATH = "https://api.binance.com/sapi/v1/asset/get-funding-asset";
const tickers = new Map(SYNTHETIC_TICKERS.map((t) => [t.symbol, t.price]));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("firma HMAC-SHA256 de Binance", () => {
  // Vector del ejemplo oficial de firma de Binance (SIGNED endpoints).
  it("coincide con el vector de la documentación", () => {
    const secret = "NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j";
    const query =
      "symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559";
    expect(signQuery(query, secret)).toBe("c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71");
  });
});

describe("permisos de la API key", () => {
  it("acepta una clave de solo lectura", () => {
    expect(checkApiRestrictions(READ_ONLY_RESTRICTIONS)).toBeNull();
  });

  it("rechaza retiros y lo dice en español", () => {
    const message = checkApiRestrictions({ ...READ_ONLY_RESTRICTIONS, enableWithdrawals: true });
    expect(message).toContain("retiros");
  });

  it("rechaza transferencias, trading y futuros, y los nombra todos", () => {
    const message = checkApiRestrictions({
      ...READ_ONLY_RESTRICTIONS,
      enableInternalTransfer: true,
      enableSpotAndMarginTrading: true,
      enableFutures: true,
    });
    expect(message).toContain("transferencias internas");
    expect(message).toContain("trading spot y margin");
    expect(message).toContain("futuros");
  });

  it("exige Enable Reading", () => {
    expect(checkApiRestrictions({ ...READ_ONLY_RESTRICTIONS, enableReading: false })).toContain("Enable Reading");
  });

  it("una respuesta sin forma esperada es un error, no una aprobación", () => {
    expect(() => checkApiRestrictions("otra cosa")).toThrow(ProviderError);
  });
});

describe("precio en USD", () => {
  it("las stablecoins valen 1", () => {
    expect(usdPrice("USDC", new Map())).toBe("1");
  });

  it("busca ASSETUSDT, luego ASSETUSDC y por último ASSETBTC * BTCUSDT", () => {
    expect(usdPrice("BNB", tickers)).toBe("600.00000000");
    expect(usdPrice("ETH", tickers)).toBe("3000.00000000");
    // 0.00001 BTC * 60000 USDT.
    expect(usdPrice("ALT", tickers)).toBe("0.6000000000");
  });

  it("sin precio devuelve undefined", () => {
    expect(usdPrice("NOPRICE", tickers)).toBeUndefined();
  });

  it("un precio de 0 (par inactivo) cuenta como sin precio", () => {
    expect(usdPrice("NU", new Map([["NUUSDT", "0.00000000"]]))).toBeUndefined();
  });
});

describe("verifyBinance", () => {
  it("rechaza la clave con retiros antes de leer saldos", async () => {
    const fake = createFakeFetch({ binance: { [KEY]: { restrictions: { ...READ_ONLY_RESTRICTIONS, enableWithdrawals: true } } } });
    await expect(verifyBinance(CREDS, { fetch: fake })).rejects.toThrow(/retiros/);
  });
});

// Fuente principal: wallet/balance con las billeteras de la cuenta sintética.
describe("readBinance con wallet/balance (fuente principal)", () => {
  const walletScenario = (wallet: SyntheticBinanceKey["wallet"] = SYNTHETIC_WALLETS) =>
    createFakeFetch({ tickers: WALLET_TICKERS, binance: { [KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet } } });
  const holding = (snapshot: Awaited<ReturnType<typeof readBinance>>, asset: string) =>
    snapshot.root.holdings.find((h) => h.assetSymbol === asset);

  it("pide todas las billeteras con quoteAsset=USDT y needBalanceDetail=true", async () => {
    const fake = walletScenario();
    await readBinance(CREDS, { fetch: fake });
    const call = fake.calls.find((c) => c.url === WALLET_PATH);
    expect(call?.query).toEqual({ quoteAsset: "USDT", needBalanceDetail: "true" });
  });

  it("una sola cuenta Binance; QQQB de Spot y Funding suma en un solo holding", async () => {
    const snapshot = await readBinance(CREDS, { fetch: walletScenario() });

    expect(snapshot.root).toMatchObject({ externalRef: "binance", name: "Binance", kind: "crypto", currency: "USD" });
    expect(snapshot.accounts).toEqual([]);
    // QQQB 0.1 Spot + 0.3 Funding = 0.4 a 500 USDT.
    expect(snapshot.root.holdings.filter((h) => h.assetSymbol === "QQQB")).toEqual([
      expect.objectContaining({ quantity: "0.4000000000", priceLocal: "500.00000000", valueLocal: "200.0000" }),
    ]);
    // 10 (TQQQB) + 200 (QQQB) + 100 (NU) + 60 (VOO) + 0.01 (USDC) + 6.5 (USDT) + 500 (BTC) + 0.2 (S) + 0.25 (ESP).
    expect(snapshot.root.ownBalance).toBe("876.9600");
  });

  it("las acciones EQ_ salen sin prefijo y con el valor que da Binance, porque no tienen ticker", async () => {
    const snapshot = await readBinance(CREDS, { fetch: walletScenario() });

    // NUUSDT existe con precio "0": no se usa. El precio sale de 100 USDT / 9 NU.
    expect(holding(snapshot, "NU")).toEqual(
      expect.objectContaining({ quantity: "9.0000000000", priceLocal: "11.1111111111", valueLocal: "100.0000" }),
    );
    // No hay VOOUSDT: 60 USDT / 0.1 VOO.
    expect(holding(snapshot, "VOO")).toEqual(
      expect.objectContaining({ quantity: "0.1000000000", priceLocal: "600.0000000000", valueLocal: "60.0000" }),
    );
    expect(snapshot.root.holdings.some((h) => h.assetSymbol.startsWith("EQ_"))).toBe(false);
    expect(snapshot.warnings).toEqual([]);
  });

  it("incluye USDⓈ-M Futures desde la misma llamada, sin llamar a la API de futuros", async () => {
    const fake = walletScenario();
    const snapshot = await readBinance(CREDS, { fetch: fake });

    expect(holding(snapshot, "USDT")).toEqual(expect.objectContaining({ quantity: "6.5000000000", valueLocal: "6.5000" }));
    expect(fake.calls.map((c) => c.url)).toEqual([
      "https://api.binance.com/sapi/v1/account/apiRestrictions",
      WALLET_PATH,
      "https://api.binance.com/api/v3/ticker/price",
    ]);
  });

  it("Earn aporta BTC, S y ESP con precio de ticker", async () => {
    const snapshot = await readBinance(CREDS, { fetch: walletScenario() });

    expect(holding(snapshot, "BTC")).toEqual(expect.objectContaining({ quantity: "0.0100000000", valueLocal: "500.0000" }));
    expect(holding(snapshot, "S")).toEqual(expect.objectContaining({ quantity: "10.0000000000", valueLocal: "0.2000" }));
    expect(holding(snapshot, "ESP")).toEqual(expect.objectContaining({ quantity: "5.0000000000", valueLocal: "0.2500" }));
  });

  it("descarta el polvo y conserva USDC 0.01 de Funding", async () => {
    const snapshot = await readBinance(CREDS, { fetch: walletScenario() });
    const symbols = snapshot.root.holdings.map((h) => h.assetSymbol);

    expect(symbols).not.toContain("EQ_BE");
    expect(symbols).not.toContain("BE");
    expect(holding(snapshot, "USDC")).toEqual(expect.objectContaining({ quantity: "0.0100000000", valueLocal: "0.0100" }));
  });

  it("no deja ningún LD* en los holdings", async () => {
    const snapshot = await readBinance(CREDS, { fetch: walletScenario() });
    expect(snapshot.root.holdings.some((h) => h.assetSymbol.startsWith("LD"))).toBe(false);
  });

  it("un LD* se omite si Earn trae su activo base; si no, conserva su símbolo", async () => {
    const wallets: SyntheticWallet[] = [
      {
        walletName: "Spot",
        assetBalances: [
          { asset: "LDBTC", free: "0.50000000" },
          { asset: "LDS", free: "1.00000000" },
        ],
      },
      { walletName: "Earn", assetBalances: [{ asset: "BTC", free: "0.10000000", btcValuation: "5000.00000000" }] },
    ];
    const snapshot = await readBinance(CREDS, { fetch: walletScenario(wallets) });
    const symbols = snapshot.root.holdings.map((h) => h.assetSymbol);

    // LDBTC se omite: Earn ya trae BTC. LDS queda como LDS porque Earn no trae S.
    expect(holding(snapshot, "BTC")?.quantity).toBe("0.1000000000");
    expect(holding(snapshot, "LDS")?.quantity).toBe("1.0000000000");
    expect(symbols).not.toContain("S");
    expect(symbols).not.toContain("LDBTC");
  });

  it("LDO en Spot queda como LDO aunque Earn no tenga O", async () => {
    const wallets: SyntheticWallet[] = [
      { walletName: "Spot", assetBalances: [{ asset: "LDO", free: "2.00000000" }] },
      { walletName: "Earn", assetBalances: [{ asset: "BTC", free: "0.10000000", btcValuation: "5000.00000000" }] },
    ];
    const snapshot = await readBinance(CREDS, { fetch: walletScenario(wallets) });
    const symbols = snapshot.root.holdings.map((h) => h.assetSymbol);

    expect(holding(snapshot, "LDO")?.quantity).toBe("2.0000000000");
    expect(symbols).not.toContain("O");
  });

  it("un activo sin ticker ni valoración queda sin precio y se avisa", async () => {
    const wallets: SyntheticWallet[] = [{ walletName: "Spot", assetBalances: [{ asset: "NOPRICE", free: "10.00000000" }] }];
    const snapshot = await readBinance(CREDS, { fetch: walletScenario(wallets) });

    expect(holding(snapshot, "NOPRICE")).toMatchObject({ priceLocal: null, valueLocal: null });
    expect(snapshot.warnings.join(" ")).toContain("NOPRICE");
    expect(snapshot.root.ownBalance).toBe("0.0000");
  });

  it("un error de wallet/balance que no es de permisos detiene la lectura", async () => {
    const fake = createFakeFetch({ tickers: WALLET_TICKERS, binance: { [KEY]: { restrictions: READ_ONLY_RESTRICTIONS } } });
    const broken = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes("wallet/balance")) return new Response(JSON.stringify({ code: -1003, msg: "x" }), { status: 429 });
      return fake(input, init);
    });
    await expect(readBinance(CREDS, { fetch: broken as unknown as typeof fetch })).rejects.toThrow(ProviderError);
    // Con un error que no es de permisos no se cae al respaldo.
    expect(fake.calls.map((c) => c.url)).not.toContain("https://api.binance.com/api/v3/account");
  });

  it("sin precios públicos no sincroniza: los saldos no pueden quedar en cero por error", async () => {
    const fake = createFakeFetch({ binance: { [KEY]: { restrictions: READ_ONLY_RESTRICTIONS } }, pricesDown: true });
    await expect(readBinance(CREDS, { fetch: fake })).rejects.toThrow(/precios/);
  });

  it("si api.binance.com responde 451, los precios salen de data-api.binance.vision", async () => {
    const fake = walletScenario();
    const blockedTickers = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === "https://api.binance.com/api/v3/ticker/price") {
        return new Response("<html>451</html>", { status: 451 });
      }
      return fake(input, init);
    }) as unknown as typeof fetch;

    const snapshot = await readBinance(CREDS, { fetch: blockedTickers });

    expect(fake.calls.map((c) => c.url)).toContain("https://data-api.binance.vision/api/v3/ticker/price");
    expect(snapshot.root.ownBalance).toBe("876.9600");
  });

  it("firma cada llamada privada y manda la API key en el header", async () => {
    const fake = walletScenario();
    await readBinance(CREDS, { fetch: fake });
    const signed = fake.calls.filter((c) => c.apiKey === KEY);
    expect(signed.length).toBeGreaterThanOrEqual(2);
    expect(signed.every((c) => c.method === "GET" || c.method === "POST")).toBe(true);
  });

  it("no tiene llamadas de escritura: solo lectura", async () => {
    const fake = walletScenario();
    await readBinance(CREDS, { fetch: fake });
    const paths = fake.calls.map((c) => c.url);
    expect(paths.some((p) => /withdraw|transfer|order|universal/i.test(p))).toBe(false);
  });
});

// Respaldo: se usa si wallet/balance niega el permiso o no trae assetBalances.
// Spot viene de /api/v3/account, Funding de get-funding-asset y Earn de Simple Earn. Futures no se lee.
describe("readBinance de respaldo", () => {
  const fallbackScenario = (overrides: Partial<SyntheticBinanceKey> = {}) =>
    createFakeFetch({ binance: { [KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied", ...overrides } } });
  const FUTURES_WARNING = "USDⓈ-M Futures no se leyó";

  it("con -2015 en wallet/balance usa Spot, get-funding-asset y Earn, y avisa que Futures no entra", async () => {
    const fake = fallbackScenario();
    const snapshot = await readBinance(CREDS, { fetch: fake });

    // BTC 1.1 * 60000 + USDT 100 + ALT 600 + BNB 600 + USDC 50 + ETH 1500 (Earn). NOPRICE no tiene precio.
    expect(snapshot.root.ownBalance).toBe("68850.0000");
    expect(snapshot.warnings.join(" ")).toContain(FUTURES_WARNING);
    expect(snapshot.warnings.join(" ")).toContain("NOPRICE");
    expect(fake.calls.map((c) => c.url)).toContain(FUNDING_PATH);
    expect(fake.calls.map((c) => c.url)).toContain("https://api.binance.com/sapi/v1/simple-earn/flexible/position");
  });

  it("sin assetBalances en la respuesta también usa el respaldo", async () => {
    const snapshot = await readBinance(CREDS, { fetch: fallbackScenario({ wallet: "sin-assetBalances" }) });
    expect(snapshot.root.ownBalance).toBe("68850.0000");
  });

  it("nunca llama a getUserAsset", async () => {
    const fake = fallbackScenario();
    await readBinance(CREDS, { fetch: fake });
    expect(fake.calls.some((c) => c.url.includes("getUserAsset"))).toBe(false);
  });

  it("EQ_ en Funding se normaliza al ticker", async () => {
    const snapshot = await readBinance(CREDS, {
      fetch: fallbackScenario({
        funding: [{ asset: "EQ_NU", free: "9.00000000", locked: "0.00000000", freeze: "0.00000000", withdrawing: "0.00000000" }],
      }),
    });
    expect(snapshot.root.holdings.find((h) => h.assetSymbol === "NU")).toMatchObject({ quantity: "9.0000000000", priceLocal: null });
    expect(snapshot.root.holdings.some((h) => h.assetSymbol.startsWith("EQ_"))).toBe(false);
  });

  it("si Earn se leyó, los LD* de Spot se ignoran", async () => {
    const spot = [...SYNTHETIC_SPOT, { asset: "LDBTC", free: "2.00000000", locked: "0.00000000" }];
    const snapshot = await readBinance(CREDS, { fetch: fallbackScenario({ spot }) });

    expect(snapshot.root.holdings.find((h) => h.assetSymbol === "BTC")?.quantity).toBe("1.1000000000");
    expect(snapshot.root.ownBalance).toBe("68850.0000");
  });

  it("si Earn no se pudo leer, el LD* de Spot se mapea al activo base", async () => {
    const spot = [...SYNTHETIC_SPOT, { asset: "LDBTC", free: "2.00000000", locked: "0.00000000" }];
    const snapshot = await readBinance(CREDS, { fetch: fallbackScenario({ spot, earn: "denied" }) });

    // BTC Spot 1.0 + LDBTC 2.0. Sin Earn no entra el 0.1 de Earn.
    expect(snapshot.root.holdings.find((h) => h.assetSymbol === "BTC")?.quantity).toBe("3.0000000000");
    expect(snapshot.warnings.join(" ")).toContain("Earn");
  });

  it("en el respaldo LDO nunca se mapea a O, con o sin Earn leído", async () => {
    const spot = [...SYNTHETIC_SPOT, { asset: "LDO", free: "2.00000000", locked: "0.00000000" }];
    const withEarn = await readBinance(CREDS, { fetch: fallbackScenario({ spot }) });
    const withoutEarn = await readBinance(CREDS, { fetch: fallbackScenario({ spot, earn: "denied" }) });

    for (const snapshot of [withEarn, withoutEarn]) {
      expect(snapshot.root.holdings.find((h) => h.assetSymbol === "LDO")?.quantity).toBe("2.0000000000");
      expect(snapshot.root.holdings.some((h) => h.assetSymbol === "O")).toBe(false);
    }
  });

  it("si Binance no da permiso para Funding, el total no lo incluye y lo avisa", async () => {
    const snapshot = await readBinance(CREDS, { fetch: fallbackScenario({ funding: "denied" }) });
    // Sin BNB ni USDC: 66000 + 100 + 600 + 1500 (earn) = 68200.
    expect(snapshot.root.ownBalance).toBe("68200.0000");
    expect(snapshot.root.holdings.map((h) => h.assetSymbol)).not.toContain("BNB");
    expect(snapshot.warnings.join(" ")).toContain("Funding");
  });

  it("si Binance no da permiso para Simple Earn, el total no lo incluye y lo avisa", async () => {
    const snapshot = await readBinance(CREDS, { fetch: fallbackScenario({ earn: "denied" }) });
    // Sin ETH ni la parte de BTC de Earn: 60000 + 100 + 600 + 600 + 50 = 61350.
    expect(snapshot.root.ownBalance).toBe("61350.0000");
    expect(snapshot.root.holdings.find((h) => h.assetSymbol === "BTC")?.quantity).toBe("1.0000000000");
    expect(snapshot.warnings.join(" ")).toContain("Earn");
  });

  it("pagina las posiciones de Simple Earn y suma todas", async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ asset: `TOK${i}`, totalAmount: "1.00000000" }));
    const snapshot = await readBinance(CREDS, { fetch: fallbackScenario({ earn: { flexible: many, locked: [] } }) });
    const tokens = snapshot.root.holdings.filter((h) => h.assetSymbol.startsWith("TOK"));
    expect(tokens).toHaveLength(150);
  });

  it("un error de Funding que no es de permisos detiene la lectura", async () => {
    const fake = createFakeFetch({ binance: { [KEY]: { restrictions: READ_ONLY_RESTRICTIONS, wallet: "denied" } } });
    const broken = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("get-funding-asset")) return new Response(JSON.stringify({ code: -1003, msg: "x" }), { status: 429 });
      return fake(input, init);
    });
    await expect(readBinance(CREDS, { fetch: broken as unknown as typeof fetch })).rejects.toThrow(ProviderError);
  });
});

describe("errores HTTP de Binance", () => {
  const blockedFetch = (status: number, body: string) =>
    vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;

  it("451 con cuerpo JSON se explica como ubicación restringida, no como código 0", async () => {
    const fetchFn = blockedFetch(451, JSON.stringify({ code: 0, msg: "Service unavailable from a restricted location" }));
    const error = await verifyBinance(CREDS, { fetch: fetchFn }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).status).toBe(422);
    expect((error as ProviderError).message).toBe(
      "Binance bloqueó la solicitud porque salió desde una ubicación restringida (HTTP 451). No es un problema de tu API key.",
    );
    expect((error as ProviderError).message).not.toContain("código 0");
  });

  it("451 con cuerpo que no es JSON no rompe el mapeo", async () => {
    const fetchFn = blockedFetch(451, "<html><body>Unavailable For Legal Reasons</body></html>");
    await expect(verifyBinance(CREDS, { fetch: fetchFn })).rejects.toThrow("HTTP 451");
  });

  it("403 con cuerpo JSON se explica como bloqueo de red o firewall", async () => {
    const fetchFn = blockedFetch(403, JSON.stringify({ code: -2015, msg: "Invalid API-key" }));
    await expect(verifyBinance(CREDS, { fetch: fetchFn })).rejects.toThrow(
      "Binance rechazó la solicitud (HTTP 403). Puede ser un bloqueo de red o del firewall de Binance; intenta de nuevo más tarde.",
    );
  });

  it("403 con cuerpo que no es JSON no rompe el mapeo", async () => {
    const fetchFn = blockedFetch(403, "Forbidden");
    await expect(verifyBinance(CREDS, { fetch: fetchFn })).rejects.toThrow("HTTP 403");
  });

  it("un código de Binance sin estado especial sigue usando su mensaje", async () => {
    const fetchFn = blockedFetch(400, JSON.stringify({ code: -1022, msg: "Signature" }));
    await expect(verifyBinance(CREDS, { fetch: fetchFn })).rejects.toThrow("La firma no coincide");
  });
});
