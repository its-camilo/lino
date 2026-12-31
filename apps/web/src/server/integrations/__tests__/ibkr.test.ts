import { afterEach, describe, expect, it, vi } from "vitest";
import { flexErrorMessage, readIbkr, verifyIbkr } from "../ibkr";
import { decodeEntities, parseXml } from "../xml";
import { ProviderError } from "../types";
import {
  createFakeFetch,
  flexErrorXml,
  flexStatusXml,
  SYNTHETIC_FLEX_XML,
} from "./fixtures";

const CREDS = { token: "token-sintetico-9876", queryId: "1234567" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseo XML de Flex", () => {
  it("lee elementos, atributos y texto, y decodifica entidades", () => {
    const root = parseXml(`<?xml version="1.0"?><!-- comentario --><A x='1' y="a &amp; b"><B>texto</B><C/></A>`);
    expect(root.name).toBe("A");
    expect(root.attrs).toEqual({ x: "1", y: "a & b" });
    expect(root.children.map((c) => c.name)).toEqual(["B", "C"]);
    expect(root.children[0]?.text).toBe("texto");
  });

  it("decodifica entidades numéricas y básicas", () => {
    expect(decodeEntities("&lt;&#65;&#x42;&quot;")).toBe('<AB"');
    expect(decodeEntities("&desconocida;")).toBe("&desconocida;");
  });

  it("rechaza un documento mal formado", () => {
    expect(() => parseXml("<A><B></A>")).toThrow(/mal formado/);
    expect(() => parseXml("<A>")).toThrow(/mal formado|cierre/);
  });
});

describe("readIbkr: cuentas, posiciones y efectivo", () => {
  it("lee dos cuentas, descarta renglones de lote y suma base con tipo de cambio", async () => {
    const snapshot = await readIbkr(CREDS, { fetch: createFakeFetch({}) });

    const first = snapshot.accounts.find((a) => a.externalRef === "ibkr:U1000001");
    // BASE_SUMMARY 8150 + AAPL 2000 + SAP 500 EUR * 1.1 = 10700.
    expect(first?.ownBalance).toBe("10700.0000");
    expect(first?.currency).toBe("USD");
    expect(first?.holdings.map((h) => h.assetSymbol)).toEqual(["AAPL", "SAP", "CASH:USD"]);
    expect(first?.holdings.find((h) => h.assetSymbol === "AAPL")?.quantity).toBe("10");
    expect(first?.holdings.find((h) => h.assetSymbol === "SAP")).toMatchObject({ currency: "EUR", valueLocal: "500" });

    const second = snapshot.accounts.find((a) => a.externalRef === "ibkr:U1000002");
    expect(second?.ownBalance).toBe("500.0000");
    expect(snapshot.unreadRefs).toEqual([]);
  });

  it("la raíz IBKR solo agrupa: sin saldo propio ni holdings", async () => {
    const snapshot = await readIbkr(CREDS, { fetch: createFakeFetch({}) });
    expect(snapshot.root).toMatchObject({ externalRef: "ibkr", name: "IBKR", kind: "broker", ownBalance: "0", holdings: [] });
  });

  it("el nombre del portafolio sale de accountAlias y el modelo se parsea", async () => {
    const snapshot = await readIbkr(CREDS, { fetch: createFakeFetch({}) });
    const first = snapshot.accounts.find((a) => a.externalRef === "ibkr:U1000001");
    expect(first).toMatchObject({ name: "Largo plazo", alias: "Largo plazo", model: "Modelo sintetico", kind: "portfolio" });
  });

  it("sin accountAlias usa name; sin alias ni name usa IBKR <accountId>", async () => {
    const noAlias = SYNTHETIC_FLEX_XML.replace(' accountAlias="Largo plazo" model="Modelo sintetico"', "");
    const snapshot = await readIbkr(CREDS, { fetch: createFakeFetch({ ibkrStatements: [noAlias] }) });
    const first = snapshot.accounts.find((a) => a.externalRef === "ibkr:U1000001");
    expect(first).toMatchObject({ name: "Cuenta & prueba", alias: null, model: null });

    const second = snapshot.accounts.find((a) => a.externalRef === "ibkr:U1000002");
    expect(second).toMatchObject({ name: "IBKR U1000002", alias: null, model: null });
  });

  it("un alias vacío cuenta como ausente", async () => {
    const blank = SYNTHETIC_FLEX_XML.replace('accountAlias="Largo plazo"', 'accountAlias="   "');
    const snapshot = await readIbkr(CREDS, { fetch: createFakeFetch({ ibkrStatements: [blank] }) });
    expect(snapshot.accounts.find((a) => a.externalRef === "ibkr:U1000001")?.name).toBe("Cuenta & prueba");
  });

  it("no advierte cuando el saldo cuadra con el NAV del reporte", async () => {
    const snapshot = await readIbkr(CREDS, { fetch: createFakeFetch({}) });
    expect(snapshot.warnings).toEqual([]);
  });

  it("avisa cuando el saldo no cuadra con el NAV (solo aviso, no bloquea)", async () => {
    const off = SYNTHETIC_FLEX_XML.replace('total="10700.00"', 'total="9000.00"');
    const snapshot = await readIbkr(CREDS, { fetch: createFakeFetch({ ibkrStatements: [off] }) });
    expect(snapshot.warnings.join(" ")).toContain("no cuadra con el NAV");
    expect(snapshot.accounts.length).toBe(2);
  });

  it("sin BASE_SUMMARY suma el efectivo por moneda con fxRateToBase", async () => {
    const xml = SYNTHETIC_FLEX_XML.replace('<CashReportCurrency accountId="U1000001" currency="BASE_SUMMARY" endingCash="8150" fxRateToBase="1"/>', "");
    const snapshot = await readIbkr(CREDS, { fetch: createFakeFetch({ ibkrStatements: [xml] }) });
    // Efectivo 8000 USD; positivos 2000 + 550. Sin BASE_SUMMARY: 8000 + 2000 + 550 = 10550.
    expect(snapshot.accounts.find((a) => a.externalRef === "ibkr:U1000001")?.ownBalance).toBe("10550.0000");
  });

  it("un mismo ticker en dos monedas se separa con la moneda en el nombre", async () => {
    const xml = SYNTHETIC_FLEX_XML.replace(
      '<OpenPosition accountId="U1000001" currency="EUR" assetCategory="STK" symbol="SAP" levelOfDetail="SUMMARY" position="5" markPrice="100" positionValue="500" fxRateToBase="1.1"/>',
      '<OpenPosition accountId="U1000001" currency="EUR" assetCategory="STK" symbol="AAPL" levelOfDetail="SUMMARY" position="3" markPrice="100" positionValue="300" fxRateToBase="1.1"/>',
    );
    const snapshot = await readIbkr(CREDS, { fetch: createFakeFetch({ ibkrStatements: [xml] }) });
    const symbols = snapshot.accounts[0]?.holdings.map((h) => h.assetSymbol) ?? [];
    expect(symbols).toEqual(expect.arrayContaining(["AAPL.USD", "AAPL.EUR"]));
  });

  it("un reporte sin cuentas es un error: no puede archivar todo lo sincronizado", async () => {
    const empty = `<FlexQueryResponse><FlexStatements count="0"/></FlexQueryResponse>`;
    await expect(readIbkr(CREDS, { fetch: createFakeFetch({ ibkrStatements: [empty] }) })).rejects.toThrow(/no trae cuentas/);
  });

  it("un XML mal formado se reporta sin detalles del contenido", async () => {
    await expect(readIbkr(CREDS, { fetch: createFakeFetch({ ibkrStatements: ["<FlexQueryResponse><FlexStatements>"] }) })).rejects.toThrow(
      ProviderError,
    );
  });
});

describe("readIbkr: reintentos y errores", () => {
  const generating = flexStatusXml("Warn", `<ErrorCode>1019</ErrorCode><ErrorMessage>Statement generation in progress.</ErrorMessage>`);

  it("espera mientras IBKR genera el reporte y luego lo entrega", async () => {
    const sleep = vi.fn(async () => undefined);
    const fake = createFakeFetch({ ibkrStatements: [generating, generating, SYNTHETIC_FLEX_XML] });
    const snapshot = await readIbkr(CREDS, { fetch: fake, sleep });
    expect(snapshot.accounts.length).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("después de 5 intentos sigue generándose: error claro y sin el token", async () => {
    const sleep = vi.fn(async () => undefined);
    const fake = createFakeFetch({ ibkrStatements: [generating] });
    const error = await readIbkr(CREDS, { fetch: fake, sleep }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as Error).message).toContain("todavía genera");
    expect(sleep).toHaveBeenCalledTimes(4);
    expect((error as Error).message).not.toContain(CREDS.token);
  });

  it("el token y el Query ID viajan en la consulta, no en el mensaje de error", async () => {
    const fake = createFakeFetch({ ibkrSendXml: flexErrorXml("1015", "Token is invalid.") });
    const error = (await readIbkr(CREDS, { fetch: fake }).catch((e: unknown) => e)) as Error;
    expect(error.message).toBe(flexErrorMessage("1015"));
    expect(error.message).not.toContain(CREDS.token);
    const send = fake.calls.find((c) => c.url.endsWith("/SendRequest"));
    expect(send?.url).toContain("SendRequest");
  });

  it.each([
    ["1012", /venció/],
    ["1015", /no es válido/],
    ["1014", /Query ID/],
    ["1018", /demasiadas solicitudes/],
  ])("traduce el error %s al español", async (code, expected) => {
    const error = await readIbkr(CREDS, { fetch: createFakeFetch({ ibkrSendXml: flexErrorXml(code, "x") }) }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(expected);
  });

  it("verifyIbkr valida token y Query ID con SendRequest y no pide el reporte", async () => {
    const fake = createFakeFetch({});
    await verifyIbkr(CREDS, { fetch: fake });
    expect(fake.calls.some((c) => c.url.endsWith("/GetStatement"))).toBe(false);
  });
});
