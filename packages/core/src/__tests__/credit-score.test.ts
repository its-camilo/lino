import { describe, expect, it } from "vitest";
import { orderCreditScoreEntries, summarizeCreditScores } from "../index";

interface Entry {
  id: string;
  score: number;
  recordedOn: string;
  createdAt: string;
}

const entry = (id: string, score: number, recordedOn: string, createdAt = "2026-01-01T00:00:00.000Z"): Entry => ({
  id,
  score,
  recordedOn,
  createdAt,
});

describe("resumen del puntaje crediticio", () => {
  it("sin registros no hay actual, anterior ni cambio", () => {
    expect(summarizeCreditScores([])).toEqual({ current: null, previous: null, change: null });
  });

  it("con un solo registro hay actual, sin anterior ni cambio", () => {
    const only = entry("a", 720, "2026-03-01");
    expect(summarizeCreditScores([only])).toEqual({ current: only, previous: null, change: null });
  });

  it("con varios, la actual es la fecha más reciente y el cambio la diferencia con la anterior", () => {
    const entries = [entry("c", 760, "2026-05-01"), entry("a", 700, "2026-01-10"), entry("b", 720, "2026-03-01")];
    const summary = summarizeCreditScores(entries);
    expect(summary.current?.id).toBe("c");
    expect(summary.previous?.id).toBe("b");
    expect(summary.change).toBe(40);
  });

  it("un puntaje que baja da cambio negativo", () => {
    const summary = summarizeCreditScores([entry("a", 800, "2026-01-01"), entry("b", 750, "2026-02-01")]);
    expect(summary.change).toBe(-50);
  });

  it("con la misma fecha gana el registro creado después", () => {
    const early = entry("x", 700, "2026-04-01", "2026-04-01T10:00:00.000Z");
    const late = entry("y", 710, "2026-04-01", "2026-04-01T15:00:00.000Z");
    const summary = summarizeCreditScores([late, early]);
    expect(summary.current?.id).toBe("y");
    expect(summary.previous?.id).toBe("x");
    expect(summary.change).toBe(10);
  });

  it("no depende del orden de entrada", () => {
    const entries = [entry("b", 720, "2026-03-01"), entry("a", 700, "2026-01-10")];
    expect(summarizeCreditScores(entries).current?.id).toBe("b");
    expect(summarizeCreditScores([...entries].reverse()).current?.id).toBe("b");
  });

  it("el orden cronológico va de la fecha más antigua a la más reciente y no altera la entrada", () => {
    const entries = [entry("c", 1, "2026-05-01"), entry("a", 2, "2026-01-10"), entry("b", 3, "2026-03-01")];
    const snapshot = JSON.stringify(entries);
    expect(orderCreditScoreEntries(entries).map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(JSON.stringify(entries)).toBe(snapshot);
  });
});
