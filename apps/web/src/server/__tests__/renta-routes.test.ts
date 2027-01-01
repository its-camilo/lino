import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getDraft } from "@/app/api/renta/route";
import { GET as getPendings } from "@/app/api/renta/pendings/route";
import { POST as postAnswer } from "@/app/api/renta/pendings/[id]/answer/route";
import { POST as postClassify } from "@/app/api/renta/transactions/[id]/classify/route";
import { GET as getExport } from "@/app/api/renta/export/route";

// Sin base de datos: DATABASE_URL vacío hace que no haya sesión posible, así que ninguna ruta llega a Postgres.
const ID = "11111111-1111-4111-8111-111111111111";
const ctx = { params: Promise.resolve({ id: ID }) };

function post(path: string, body: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("rutas de Renta con el módulo apagado", () => {
  // MODULE_RENTA viene apagado por defecto; se fuerza explícitamente.
  beforeEach(setOff);

  it("GET /api/renta responde 404", async () => {
    const response = await getDraft(new Request("http://localhost/api/renta?year=2026"));
    expect(response.status).toBe(404);
  });

  it("GET /api/renta/pendings responde 404", async () => {
    const response = await getPendings(new Request("http://localhost/api/renta/pendings"));
    expect(response.status).toBe(404);
  });

  it("POST de respuesta responde 404 sin leer el cuerpo", async () => {
    const response = await postAnswer(post(`/api/renta/pendings/${ID}/answer`, {}), ctx);
    expect(response.status).toBe(404);
  });

  it("POST de clasificación responde 404", async () => {
    const response = await postClassify(post(`/api/renta/transactions/${ID}/classify`, {}), ctx);
    expect(response.status).toBe(404);
  });

  it("GET de exportación responde 404", async () => {
    const response = await getExport(new Request("http://localhost/api/renta/export?year=2026&format=csv"));
    expect(response.status).toBe(404);
  });
});

describe("rutas de Renta con el módulo encendido y sin sesión", () => {
  beforeEach(setOn);

  it("GET /api/renta responde 401", async () => {
    const response = await getDraft(new Request("http://localhost/api/renta?year=2026"));
    expect(response.status).toBe(401);
  });

  it("GET /api/renta/export responde 401", async () => {
    const response = await getExport(new Request("http://localhost/api/renta/export?year=2026&format=csv"));
    expect(response.status).toBe(401);
  });

  it("POST de respuesta responde 401", async () => {
    const response = await postAnswer(
      post(`/api/renta/pendings/${ID}/answer`, { action: "dismiss", idempotencyKey: "clave-de-prueba-1" }),
      ctx,
    );
    expect(response.status).toBe(401);
  });

  it("GET de pendientes responde 401", async () => {
    const response = await getPendings(new Request("http://localhost/api/renta/pendings"));
    expect(response.status).toBe(401);
  });
});

function setOff() {
  vi.stubEnv("MODULE_RENTA", "false");
  vi.stubEnv("DATABASE_URL", "");
}

function setOn() {
  vi.stubEnv("MODULE_RENTA", "true");
  vi.stubEnv("DATABASE_URL", "");
}
