import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAutomaticRiskFree, superfinancieraUrl } from "./risk-free";

const HOUR = 3_600_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("superfinancieraUrl", () => {
  it("filtra overnight en pesos (uca 4, subcuenta 20) y pide del más reciente al más antiguo", () => {
    const url = new URL(superfinancieraUrl());
    expect(url.origin + url.pathname).toBe("https://www.datos.gov.co/resource/axk9-g2nh.json");
    expect(url.searchParams.get("$where")).toBe("uca='4' AND subcuenta='20'");
    expect(url.searchParams.get("$order")).toBe("fechacorte DESC");
    expect(url.searchParams.get("$select")).toBe("fechacorte,tasa,monto");
  });
});

describe("loadAutomaticRiskFree", () => {
  const rows = [
    { fechacorte: "2026-12-29T00:00:00.000", tasa: "12.4", monto: "100" },
    { fechacorte: "2026-12-29T00:00:00.000", tasa: "12.6", monto: "300" },
  ];

  it("lee la tasa del día y la guarda en caché unas horas", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(rows), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const first = await loadAutomaticRiskFree("2026-12-30", 1_000_000);
    expect(first).toEqual({ ok: true, average: { date: "2026-12-29", annualFraction: "0.125500", rows: 2 } });

    // Dentro de la ventana de caché no vuelve a consultar.
    await loadAutomaticRiskFree("2026-12-30", 1_000_000 + 5 * HOUR);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("si la fuente responde con error, no inventa tasa", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("caído", { status: 503 })));
    const result = await loadAutomaticRiskFree("2026-12-30", 9_000_000_000);
    expect(result.ok).toBe(false);
  });

  it("si no llegan filas utilizables, tampoco hay tasa", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
    const result = await loadAutomaticRiskFree("2026-12-30", 9_100_000_000);
    expect(result.ok).toBe(false);
  });
});
