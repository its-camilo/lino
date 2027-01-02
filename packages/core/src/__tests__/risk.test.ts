import { describe, expect, it } from "vitest";
import { computeRiskIndicators, type PerformancePoint } from "../index";

// Serie diaria desde el 1 de enero de 2027, un punto por día calendario.
function series(netWorths: string[], flows: string[] = []): PerformancePoint[] {
  return netWorths.map((netWorth, index) => ({
    date: new Date(Date.UTC(2027, 0, 1 + index)).toISOString().slice(0, 10),
    netWorth,
    netExternalFlow: flows[index] ?? "0",
  }));
}

// Serie A: 100, 110, 99, 108,9, 98,01, 107,811, 118,5921, 106,73289, 117,406179.
// Retornos: +10, −10, +10, −10, +10, +10, −10, +10 %. Días: 8. Positivos: 5.
const SERIES_A = ["100", "110", "99", "108.9", "98.01", "107.811", "118.5921", "106.73289", "117.406179"];

describe("computeRiskIndicators: serie A con valores hechos a mano", () => {
  // Tasa libre de riesgo 0: así Sharpe y Sortino quedan con la media y la desviación puras.
  const indicators = () => computeRiskIndicators(series(SERIES_A), 0);

  it("cuenta 8 días de retorno, todos de un solo día", () => {
    expect(indicators().returnDays).toBe(8);
    expect(indicators().sampleDays).toBe(8);
    expect(indicators().skippedDays).toBe(0);
  });

  it("TWR: 1,1⁵ · 0,9³ − 1 = 17,406179 % → 17,41", () => {
    expect(indicators().twr).toEqual({ status: "ok", value: "17.41" });
  });

  it("volatilidad: media 2,5 %, desviación muestral 0,1035098 · √365 = 197,76 %", () => {
    expect(indicators().volatility).toEqual({ status: "ok", value: "197.76" });
  });

  it("Sharpe con tasa 0: 0,025 / 0,1035098 · √365 = 4,61", () => {
    expect(indicators().sharpe).toEqual({ status: "ok", value: "4.61" });
  });

  it("Sortino con tasa 0: 0,025 / √(3 · 0,01 / 8) · √365 = 7,80", () => {
    expect(indicators().sortino).toEqual({ status: "ok", value: "7.80" });
  });

  it("Sharpe y Sortino con tasa diaria de 12,4595 % E.A. (0,0003217585): 4,55 y 7,67", () => {
    const withRate = computeRiskIndicators(series(SERIES_A), 0.0003217585225994135);
    expect(withRate.sharpe).toEqual({ status: "ok", value: "4.55" });
    expect(withRate.sortino).toEqual({ status: "ok", value: "7.67" });
  });

  it("máximo drawdown: −10,90 % en el día 4 desde el pico del 2 de enero; recuperado el 7 de enero", () => {
    // El índice llega a 1,1 el 2 de enero. Mínimo 0,9801 / 1,1 − 1 = −10,90 %. Recupera 1,1 el 7 de enero (1,185921).
    // Duración del 2 al 7 de enero: 5 días. Hoy, 1,17406179 / 1,185921 − 1 = −1,00 %.
    expect(indicators().maxDrawdown).toEqual({
      status: "ok",
      value: {
        pct: "-10.90",
        currentPct: "-1.00",
        peakDate: "2027-01-02",
        recoveryDate: "2027-01-07",
        ongoing: false,
        durationDays: 5,
      },
    });
  });

  it("mejor y peor día: primer +10 % (2 de enero) y primer −10 % (3 de enero)", () => {
    expect(indicators().bestDay).toEqual({ status: "ok", value: { pct: "10.00", date: "2027-01-02" } });
    expect(indicators().worstDay).toEqual({ status: "ok", value: { pct: "-10.00", date: "2027-01-03" } });
  });

  it("días positivos: 5 de 8 = 62,50 %", () => {
    expect(indicators().positiveDays).toEqual({ status: "ok", value: "62.50" });
  });

  it("sin 30 días, CAGR y Calmar son datos insuficientes", () => {
    expect(indicators().cagr).toEqual({ status: "insufficient", required: 30, available: 8 });
    expect(indicators().calmar).toEqual({ status: "insufficient", required: 30, available: 8 });
  });

  it("sin tasa libre de riesgo, Sharpe y Sortino no aplican con la razón", () => {
    const none = computeRiskIndicators(series(SERIES_A), null);
    expect(none.sharpe.status).toBe("na");
    expect(none.sortino.status).toBe("na");
    if (none.sharpe.status === "na") expect(none.sharpe.reason).toContain("Perfil → Ajustes");
    expect(none.volatility.status).toBe("ok");
  });
});

describe("computeRiskIndicators: CAGR, Calmar y caída sin recuperar", () => {
  // 31 puntos: 100, 110, 99 y 99 hasta el final. Retornos: +10 %, −10 % y 28 días en 0. Duración: 30 días.
  const values = ["100", "110", "99", ...Array.from({ length: 28 }, () => "99")];

  it("CAGR = 0,99^(365/30) − 1 = −11,51 % y Calmar = −11,51 / 10 = −1,15", () => {
    const indicators = computeRiskIndicators(series(values), 0);
    expect(indicators.cagr).toEqual({ status: "ok", value: "-11.51" });
    expect(indicators.calmar).toEqual({ status: "ok", value: "-1.15" });
  });

  it("la caída sigue en curso: desde el 2 de enero hasta el último día, 29 días", () => {
    const { maxDrawdown } = computeRiskIndicators(series(values), 0);
    expect(maxDrawdown).toEqual({
      status: "ok",
      value: {
        pct: "-10.00",
        currentPct: "-10.00",
        peakDate: "2027-01-02",
        recoveryDate: null,
        ongoing: true,
        durationDays: 29,
      },
    });
  });

  it("Sharpe de una serie de media cero es 0,00", () => {
    expect(computeRiskIndicators(series(values), 0).sharpe).toEqual({ status: "ok", value: "0.00" });
  });

  it("posiciones positivas: 1 de 30 días = 3,33 %", () => {
    expect(computeRiskIndicators(series(values), 0).positiveDays).toEqual({ status: "ok", value: "3.33" });
  });
});

describe("computeRiskIndicators: datos insuficientes", () => {
  it("con dos puntos, el TWR sirve y la volatilidad pide 7 días", () => {
    const indicators = computeRiskIndicators(series(["100", "110"]), 0);
    expect(indicators.twr).toEqual({ status: "ok", value: "10.00" });
    expect(indicators.volatility).toEqual({ status: "insufficient", required: 7, available: 1 });
    expect(indicators.sharpe).toEqual({ status: "insufficient", required: 7, available: 1 });
    expect(indicators.sortino).toEqual({ status: "insufficient", required: 7, available: 1 });
    expect(indicators.cagr).toEqual({ status: "insufficient", required: 30, available: 1 });
    expect(indicators.positiveDays).toEqual({ status: "ok", value: "100.00" });
  });

  it("sin puntos, todos los indicadores piden datos y ninguno devuelve número", () => {
    const indicators = computeRiskIndicators([], null);
    expect(indicators.returnDays).toBe(0);
    expect(indicators.twr).toEqual({ status: "insufficient", required: 1, available: 0 });
    expect(indicators.maxDrawdown).toEqual({ status: "insufficient", required: 1, available: 0 });
    expect(indicators.bestDay).toEqual({ status: "insufficient", required: 1, available: 0 });
    expect(indicators.volatility).toEqual({ status: "insufficient", required: 7, available: 0 });
  });

  it("un intervalo de varios días no entra en la muestra diaria, pero sí en el TWR", () => {
    // 100 → 110 (un día) y 110 → 132 en dos días (falta un snapshot). TWR = 1,1 · 1,2 − 1 = 32 %.
    const indicators = computeRiskIndicators(
      [
        { date: "2027-01-01", netWorth: "100", netExternalFlow: "0" },
        { date: "2027-01-02", netWorth: "110", netExternalFlow: "0" },
        { date: "2027-01-04", netWorth: "132", netExternalFlow: "0" },
      ],
      0,
    );
    expect(indicators.returnDays).toBe(2);
    expect(indicators.sampleDays).toBe(1);
    expect(indicators.twr).toEqual({ status: "ok", value: "32.00" });
    expect(indicators.bestDay).toEqual({ status: "ok", value: { pct: "10.00", date: "2027-01-02" } });
    expect(indicators.volatility).toEqual({ status: "insufficient", required: 7, available: 1 });
  });

  it("el tramo inicial sin capital no cuenta como retorno ni como cero", () => {
    // Tres días con saldo 0 antes del primer saldo: no hay retorno. Solo 100 → 110 cuenta: TWR 10 %.
    const indicators = computeRiskIndicators(series(["0", "0", "0", "100", "110"]), 0);
    expect(indicators.skippedDays).toBe(3);
    expect(indicators.returnDays).toBe(1);
    expect(indicators.twr).toEqual({ status: "ok", value: "10.00" });
  });
});

describe("computeRiskIndicators: denominadores en cero", () => {
  const flat = series(Array.from({ length: 31 }, () => "100"));

  it("sin variación: la volatilidad es 0,00 %; Sharpe y Sortino no aplican, con razón y sin Infinity ni NaN", () => {
    const indicators = computeRiskIndicators(flat, 0);
    expect(indicators.volatility).toEqual({ status: "ok", value: "0.00" });
    expect(indicators.sharpe).toEqual({
      status: "na",
      reason: "Los rendimientos no varían, así que Sharpe no aplica.",
    });
    expect(indicators.sortino.status).toBe("na");
    expect(JSON.stringify(indicators)).not.toMatch(/Infinity|NaN/);
  });

  it("sin caídas, el máximo drawdown es 0,00 % sin pico; Calmar no aplica", () => {
    const indicators = computeRiskIndicators(flat, 0);
    expect(indicators.maxDrawdown).toEqual({
      status: "ok",
      value: { pct: "0.00", currentPct: "0.00", peakDate: null, recoveryDate: null, ongoing: false, durationDays: 0 },
    });
    expect(indicators.calmar).toEqual({ status: "na", reason: "Sin caídas en el periodo, Calmar no aplica." });
  });

  it("el CAGR de una serie plana es 0,00 y el TWR también", () => {
    const indicators = computeRiskIndicators(flat, 0);
    expect(indicators.twr).toEqual({ status: "ok", value: "0.00" });
    expect(indicators.cagr).toEqual({ status: "ok", value: "0.00" });
  });
});

describe("computeRiskIndicators: CAGR desde el primer saldo positivo", () => {
  it("una cuenta creada ayer no anualiza un día: el CAGR pide 30 días desde el saldo inicial", () => {
    // 30 días sin saldo y luego dos días con saldo: 31 días calendario, pero solo 1 se anualiza.
    const values = [...Array.from({ length: 30 }, () => "0"), "100", "110"];
    const indicators = computeRiskIndicators(series(values), 0);
    expect(indicators.cagr).toEqual({ status: "insufficient", required: 30, available: 1 });
    expect(indicators.calmar).toEqual({ status: "insufficient", required: 30, available: 1 });
    // El TWR no cambia: los días sin saldo no tienen retorno y el índice empieza en el primer saldo.
    expect(indicators.twr).toEqual({ status: "ok", value: "10.00" });
    expect(indicators.skippedDays).toBe(30);
  });

  it("con 30 días desde el primer saldo, el CAGR es el mismo que sin el tramo inicial", () => {
    const values = Array.from({ length: 31 }, (_, index) => String(1000 + (100 * index) / 30));
    values[30] = "1100";
    const withoutPrefix = computeRiskIndicators(series(values), 0);
    const withPrefix = computeRiskIndicators(series([...Array.from({ length: 10 }, () => "0"), ...values]), 0);
    expect(withPrefix.cagr).toEqual(withoutPrefix.cagr);
    expect(withPrefix.calmar).toEqual(withoutPrefix.calmar);
    expect(withPrefix.skippedDays).toBe(10);
  });
});
