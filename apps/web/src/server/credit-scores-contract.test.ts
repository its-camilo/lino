import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CreateCreditScoreInputSchema,
  DeleteCreditScoreMcpInputSchema,
  todayInBogotaIso,
  UpdateCreditScoreInputSchema,
  UpsertCreditScoreMcpInputSchema,
} from "@lino/contracts";
import { POST as postScore } from "@/app/api/credit-scores/route";
import { PATCH as patchScore } from "@/app/api/credit-scores/[id]/route";
import { enabledMcpTools } from "./mcp/registry";
import { summarizeCreditScoreDelete, summarizeCreditScoreUpsert } from "./mcp/summaries";

const KEY = "puntaje-de-prueba-1";
const ID = "00000000-0000-4000-8000-0000000000aa";
const TODAY = todayInBogotaIso();

describe("fecha de hoy en Bogotá", () => {
  it("usa el día civil de Bogotá, no el de UTC", () => {
    // 2026-05-04 02:00 UTC es 2026-05-03 en Bogotá (UTC−5).
    expect(todayInBogotaIso(new Date("2026-05-04T02:00:00Z"))).toBe("2026-05-03");
    expect(todayInBogotaIso(new Date("2026-05-04T06:00:00Z"))).toBe("2026-05-04");
  });

  it("tiene formato YYYY-MM-DD", () => {
    expect(TODAY).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("alta de puntaje", () => {
  it("acepta un puntaje entero, con fecha de hoy y fuente por defecto", () => {
    const parsed = CreateCreditScoreInputSchema.safeParse({ score: 712, recordedOn: TODAY, idempotencyKey: KEY });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.source).toBeUndefined();
  });

  it("rechaza fechas futuras", () => {
    const tomorrow = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect(CreateCreditScoreInputSchema.safeParse({ score: 700, recordedOn: tomorrow, idempotencyKey: KEY }).success).toBe(false);
  });

  it("rechaza puntajes negativos, decimales y texto", () => {
    for (const score of [-1, 7.5, "700"]) {
      expect(CreateCreditScoreInputSchema.safeParse({ score, recordedOn: TODAY, idempotencyKey: KEY }).success, String(score)).toBe(false);
    }
  });

  it("rechaza fechas mal formadas y fuentes vacías", () => {
    expect(CreateCreditScoreInputSchema.safeParse({ score: 700, recordedOn: "03/05/2026", idempotencyKey: KEY }).success).toBe(false);
    expect(CreateCreditScoreInputSchema.safeParse({ score: 700, recordedOn: TODAY, source: "   ", idempotencyKey: KEY }).success).toBe(false);
  });

  it("exige idempotencyKey y no admite campos desconocidos", () => {
    expect(CreateCreditScoreInputSchema.safeParse({ score: 700, recordedOn: TODAY }).success).toBe(false);
    expect(CreateCreditScoreInputSchema.safeParse({ score: 700, recordedOn: TODAY, idempotencyKey: KEY, userId: "otro" }).success).toBe(false);
  });
});

describe("edición de puntaje", () => {
  it("exige al menos un campo para cambiar", () => {
    expect(UpdateCreditScoreInputSchema.safeParse({ idempotencyKey: KEY }).success).toBe(false);
    expect(UpdateCreditScoreInputSchema.safeParse({ score: 650, idempotencyKey: KEY }).success).toBe(true);
  });

  it("también valida la fecha futura al editar", () => {
    const later = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect(UpdateCreditScoreInputSchema.safeParse({ recordedOn: later, idempotencyKey: KEY }).success).toBe(false);
  });
});

describe("herramienta MCP de puntaje", () => {
  it("sin id crea y exige score y fecha", () => {
    expect(UpsertCreditScoreMcpInputSchema.safeParse({ recordedOn: TODAY, idempotencyKey: KEY }).success).toBe(false);
    expect(UpsertCreditScoreMcpInputSchema.safeParse({ score: 700, idempotencyKey: KEY }).success).toBe(false);
    expect(UpsertCreditScoreMcpInputSchema.safeParse({ score: 700, recordedOn: TODAY, idempotencyKey: KEY }).success).toBe(true);
  });

  it("con id edita y exige al menos un campo", () => {
    expect(UpsertCreditScoreMcpInputSchema.safeParse({ id: ID, idempotencyKey: KEY }).success).toBe(false);
    expect(UpsertCreditScoreMcpInputSchema.safeParse({ id: ID, source: "Datacrédito", idempotencyKey: KEY }).success).toBe(true);
  });

  it("borrar exige id y clave de idempotencia", () => {
    expect(DeleteCreditScoreMcpInputSchema.safeParse({ id: ID, idempotencyKey: KEY }).success).toBe(true);
    expect(DeleteCreditScoreMcpInputSchema.safeParse({ id: "no-uuid", idempotencyKey: KEY }).success).toBe(false);
    expect(DeleteCreditScoreMcpInputSchema.safeParse({ id: ID }).success).toBe(false);
  });

  it("se registra: listar es lectura; registrar, editar y borrar son escrituras con idempotencyKey", () => {
    const tools = new Map(enabledMcpTools({ MODULE_ANALISIS: "true" }).map((tool) => [tool.name, tool]));
    expect(tools.get("list_credit_scores")?.scope).toBe("lino:read");
    expect(tools.get("upsert_credit_score")?.scope).toBe("lino:write");
    expect(tools.get("delete_credit_score")?.scope).toBe("lino:write");
    expect(tools.get("upsert_credit_score")?.module).toBe("analisis");
  });

  it("sin el módulo de análisis no se exponen las herramientas de puntaje", () => {
    const names = enabledMcpTools({}).map((tool) => tool.name);
    expect(names).not.toContain("upsert_credit_score");
    expect(names).not.toContain("list_credit_scores");
  });

  it("los resúmenes para confirmar describen la acción en español", () => {
    expect(summarizeCreditScoreUpsert({ score: 700, recordedOn: "2026-03-01" })).toBe(
      "Registrar puntaje crediticio 700 del 2026-03-01 (Bancolombia)",
    );
    expect(summarizeCreditScoreUpsert({ id: ID, score: 720 })).toBe("Editar puntaje crediticio 00000000: puntaje 720");
    expect(summarizeCreditScoreDelete({ id: ID })).toBe("Borrar puntaje crediticio 00000000");
  });
});

describe("endpoints de puntaje", () => {
  // Con el módulo apagado las rutas responden 404. Estas pruebas lo encienden para llegar a la sesión.
  const previous = process.env["MODULE_ANALISIS"];
  beforeAll(() => {
    process.env["MODULE_ANALISIS"] = "true";
  });
  afterAll(() => {
    if (previous === undefined) delete process.env["MODULE_ANALISIS"];
    else process.env["MODULE_ANALISIS"] = previous;
  });

  it("con el módulo apagado, las rutas responden 404", async () => {
    const off = process.env["MODULE_ANALISIS"];
    delete process.env["MODULE_ANALISIS"];
    try {
      const response = await postScore(
        new Request("http://localhost/api/credit-scores", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ score: 700, recordedOn: TODAY, idempotencyKey: KEY }),
        }),
      );
      expect(response.status).toBe(404);
    } finally {
      if (off !== undefined) process.env["MODULE_ANALISIS"] = off;
    }
  });

  it("sin sesión, crear responde 401 y no llega a la base", async () => {
    const response = await postScore(
      new Request("http://localhost/api/credit-scores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score: 700, recordedOn: TODAY, idempotencyKey: KEY }),
      }),
    );
    expect(response.status).toBe(401);
  });

  it("sin sesión, editar responde 401 aunque el id sea válido", async () => {
    const response = await patchScore(
      new Request(`http://localhost/api/credit-scores/${ID}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score: 700, idempotencyKey: KEY }),
      }),
      { params: Promise.resolve({ id: ID }) },
    );
    expect(response.status).toBe(401);
  });

  it("sin sesión responde 401 también con un id mal formado: la sesión se valida primero", async () => {
    const response = await patchScore(
      new Request("http://localhost/api/credit-scores/no-uuid", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score: 700, idempotencyKey: KEY }),
      }),
      { params: Promise.resolve({ id: "no-uuid" }) },
    );
    expect(response.status).toBe(401);
  });
});
