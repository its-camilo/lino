import { afterEach, describe, expect, it, vi } from "vitest";
import { checkApiRestrictions, readBinance, signQuery, usdPrice, verifyBinance } from "../binance";
import { ProviderError } from "../types";
import {
  createFakeFetch,
  READ_ONLY_RESTRICTIONS,
  SYNTHETIC_SPOT,
  SYNTHETIC_TICKERS,
  type SyntheticBinanceKey,
} from "./fixtures";

const KEY = "clave-sintetica-0001";
const CREDS = { apiKey: KEY, apiSecret: "secreto-sintetico-0001" };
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
});

describe("verifyBinance", () => {
  it("rechaza la clave con retiros antes de leer saldos", async () => {
    const fake = createFakeFetch({ binance: { [KEY]: { restrictions: { ...READ_ONLY_RESTRICTIONS, enableWithdrawals: true } } } });
    await expect(verifyBinance(CREDS, { fetch: fake })).rejects.toThrow(/retiros/);
  });
});

describe("readBinance", () => {
  const scenario = (overrides: Partial<SyntheticBinanceKey> = {}) =>
    createFakeFetch({ binance: { [KEY]: { restrictions: READ_ONLY_RESTRICTIONS, ...overrides } } });

  it("produce una sola cuenta Binance con holdings por activo sumando Spot, Funding y Earn", async () => {
    const snapshot = await readBinance(CREDS, { fetch: scenario() });

    expect(snapshot.root).toMatchObject({ externalRef: "binance", name: "Binance", kind: "crypto", currency: "USD" });
    expect(snapshot.accounts).toEqual([]);
    // BTC 1.0 (spot) + 0.1 (earn) = 1.1 * 60000 = 66000. Total: 66000 + USDT 100 + ALT 600 + BNB 600 + USDC 50 + ETH 1500.
    expect(snapshot.root.ownBalance).toBe("68850.0000");

    const btc = snapshot.root.holdings.filter((h) => h.assetSymbol === "BTC");
    expect(btc).toHaveLength(1);
    expect(btc[0]).toMatchObject({ quantity: "1.1000000000", priceLocal: "60000.00000000", valueLocal: "66000.0000" });
  });

  it("un activo en varias billeteras aparece una vez; ETH viene solo de Earn", async () => {
    const snapshot = await readBinance(CREDS, { fetch: scenario() });
    const eth = snapshot.root.holdings.filter((h) => h.assetSymbol === "ETH");
    // ETH en Spot es cero y se descarta. Earn aporta 0.5.
    expect(eth).toEqual([expect.objectContaining({ quantity: "0.5000000000", valueLocal: "1500.0000" })]);
    expect(snapshot.root.holdings.map((h) => h.assetSymbol).sort()).toEqual(["ALT", "BNB", "BTC", "ETH", "NOPRICE", "USDC", "USDT"]);
  });

  it("deja el holding sin precio con valor null y lo avisa", async () => {
    const snapshot = await readBinance(CREDS, { fetch: scenario() });
    expect(snapshot.root.holdings.find((h) => h.assetSymbol === "NOPRICE")).toMatchObject({ priceLocal: null, valueLocal: null });
    expect(snapshot.warnings.join(" ")).toContain("NOPRICE");
  });

  it("si Binance no da permiso para Funding, el total no lo incluye y lo avisa", async () => {
    const snapshot = await readBinance(CREDS, { fetch: scenario({ funding: "denied" }) });
    // Sin BNB ni USDC: 66000 + 100 + 600 + 1500 (earn) = 68200.
    expect(snapshot.root.ownBalance).toBe("68200.0000");
    expect(snapshot.root.holdings.map((h) => h.assetSymbol)).not.toContain("BNB");
    expect(snapshot.warnings.join(" ")).toContain("Funding");
  });

  it("si Binance no da permiso para Simple Earn, el total no lo incluye y lo avisa", async () => {
    const snapshot = await readBinance(CREDS, { fetch: scenario({ earn: "denied" }) });
    // Sin ETH ni la parte de BTC de Earn: 60000 + 100 + 600 + 600 + 50 = 61350.
    expect(snapshot.root.ownBalance).toBe("61350.0000");
    expect(snapshot.root.holdings.find((h) => h.assetSymbol === "BTC")?.quantity).toBe("1.0000000000");
    expect(snapshot.warnings.join(" ")).toContain("Earn");
  });

  it("pagina las posiciones de Simple Earn y suma todas", async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ asset: `TOK${i}`, totalAmount: "1.00000000" }));
    const snapshot = await readBinance(CREDS, {
      fetch: scenario({ earn: { flexible: many, locked: [] } }),
    });
    const tokens = snapshot.root.holdings.filter((h) => h.assetSymbol.startsWith("TOK"));
    expect(tokens).toHaveLength(150);
  });

  it("un error de Funding que no es de permisos detiene la lectura", async () => {
    const fake = createFakeFetch({ binance: { [KEY]: { restrictions: READ_ONLY_RESTRICTIONS, spot: SYNTHETIC_SPOT } } });
    const broken = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("getUserAsset")) return new Response(JSON.stringify({ code: -1003, msg: "x" }), { status: 429 });
      return fake(input, init);
    });
    await expect(readBinance(CREDS, { fetch: broken as unknown as typeof fetch })).rejects.toThrow(ProviderError);
  });

  it("sin precios públicos no sincroniza: los saldos no pueden quedar en cero por error", async () => {
    const fake = createFakeFetch({ binance: { [KEY]: { restrictions: READ_ONLY_RESTRICTIONS } }, pricesDown: true });
    await expect(readBinance(CREDS, { fetch: fake })).rejects.toThrow(/precios/);
  });

  it("firma cada llamada privada y manda la API key en el header", async () => {
    const fake = scenario();
    await readBinance(CREDS, { fetch: fake });
    const signed = fake.calls.filter((c) => c.apiKey === KEY);
    expect(signed.length).toBeGreaterThanOrEqual(3);
    expect(signed.every((c) => c.method === "GET" || c.method === "POST")).toBe(true);
  });

  it("usa los endpoints por activo, no wallet/balance (que solo da totales en BTC por billetera)", async () => {
    const fake = scenario();
    await readBinance(CREDS, { fetch: fake });
    const paths = fake.calls.map((c) => c.url);
    expect(paths).not.toContain("https://api.binance.com/sapi/v1/asset/wallet/balance");
    expect(paths).toContain("https://api.binance.com/sapi/v1/simple-earn/flexible/position");
    expect(paths).toContain("https://api.binance.com/sapi/v1/simple-earn/locked/position");
  });

  it("no tiene llamadas de escritura: solo lectura", async () => {
    const fake = scenario();
    await readBinance(CREDS, { fetch: fake });
    const paths = fake.calls.map((c) => c.url);
    expect(paths.some((p) => /withdraw|transfer|order|universal/i.test(p))).toBe(false);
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

  it("si api.binance.com responde 451, los precios salen de data-api.binance.vision", async () => {
    const fake = createFakeFetch({ binance: { [KEY]: { restrictions: READ_ONLY_RESTRICTIONS } } });
    const blockedTickers = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === "https://api.binance.com/api/v3/ticker/price") {
        return new Response("<html>451</html>", { status: 451 });
      }
      return fake(input, init);
    }) as unknown as typeof fetch;

    const snapshot = await readBinance(CREDS, { fetch: blockedTickers });

    expect(fake.calls.map((c) => c.url)).toContain("https://data-api.binance.vision/api/v3/ticker/price");
    // Mismos precios que en las pruebas normales: 68850 USD.
    expect(snapshot.root.ownBalance).toBe("68850.0000");
  });
});
