import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as listRoute } from "@/app/api/integrations/route";
import { PUT as putRoute } from "@/app/api/integrations/[provider]/route";
import { POST as syncRoute } from "@/app/api/integrations/[provider]/sync/route";
import { POST as testRoute } from "@/app/api/integrations/[provider]/test/route";
import { integrationsEnabled } from "../guard";

// Estas pruebas no tocan la base: el guardia responde antes de cualquier consulta.
const ctx = (provider: string) => ({ params: Promise.resolve({ provider }) });
const jsonRequest = (body: unknown) =>
  new Request("http://localhost/api/integrations/binance", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("MODULE_INTEGRACIONES apagado", () => {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env.MODULE_INTEGRACIONES;
    process.env.MODULE_INTEGRACIONES = "false";
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.MODULE_INTEGRACIONES;
    else process.env.MODULE_INTEGRACIONES = previous;
  });

  it("el flag decide el módulo", () => {
    expect(integrationsEnabled({ MODULE_INTEGRACIONES: "false" })).toBe(false);
    expect(integrationsEnabled({ MODULE_INTEGRACIONES: "true" })).toBe(true);
  });

  it("todas las rutas responden 404 aunque no haya sesión", async () => {
    const list = await listRoute(new Request("http://localhost/api/integrations"));
    expect(list.status).toBe(404);

    const put = await putRoute(jsonRequest({}), ctx("binance"));
    expect(put.status).toBe(404);

    const test = await testRoute(new Request("http://localhost/x", { method: "POST" }), ctx("binance"));
    expect(test.status).toBe(404);

    const sync = await syncRoute(new Request("http://localhost/x", { method: "POST" }), ctx("binance"));
    expect(sync.status).toBe(404);
  });

  it("un proveedor desconocido también responde 404", async () => {
    const response = await putRoute(jsonRequest({}), ctx("kraken"));
    expect(response.status).toBe(404);
  });
});
