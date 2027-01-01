import { describe, expect, it, vi } from "vitest";
import type { Db } from "@lino/db";
import { runNightlyJob } from "../jobs/nightly";

// Las dependencias se inyectan: el job no toca la base en estas pruebas.
const DB = {} as Db;
const ENV = { MODULE_INTEGRACIONES: "true" };

describe("orden del trabajo nocturno", () => {
  it("acumula rendimientos antes de sincronizar integraciones y de escribir snapshots", async () => {
    const order: string[] = [];
    const result = await runNightlyJob(DB, ENV, "2027-01-01", {
      listUsers: async () => ["u1"],
      accrue: async () => {
        order.push("accrue");
        return { failed: 0 };
      },
      syncUser: async (_db, _uid, provider) => {
        order.push(`sync:${provider}`);
        return "ok";
      },
      snapshot: async () => {
        order.push("snapshot");
      },
    });
    expect(order).toEqual(["accrue", "sync:binance", "sync:ibkr", "snapshot"]);
    expect(result.ok).toBe(true);
  });

  it("una excepción inesperada de rendimientos no impide los snapshots y deja ok en falso", async () => {
    const snapshot = vi.fn(async () => undefined);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await runNightlyJob(DB, ENV, "2027-01-01", {
      listUsers: async () => ["u1"],
      accrue: async () => {
        throw new Error("conexión perdida");
      },
      syncUser: async () => "ok",
      snapshot,
    });
    spy.mockRestore();

    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: false, failed: 0, accrualFailures: 1 });
  });

  it("un fallo de rendimientos de un usuario deja ok en falso pero sigue con los snapshots", async () => {
    const snapshot = vi.fn(async () => undefined);
    const result = await runNightlyJob(DB, { MODULE_INTEGRACIONES: "false" }, "2027-01-01", {
      listUsers: async () => ["u1", "u2"],
      accrue: async () => ({ failed: 1 }),
      snapshot,
    });

    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: false, users: 2, failed: 0, accrualFailures: 1 });
  });
});
