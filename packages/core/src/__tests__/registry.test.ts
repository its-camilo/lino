import { describe, expect, it } from "vitest";
import { ModuleIdSchema } from "@lino/contracts";
import { getEnabledModules, getManifest, isModuleEnabled, MODULE_MANIFESTS } from "../registry";

describe("MODULE_MANIFESTS", () => {
  it("cubre todos los ids de contracts, una sola vez", () => {
    const ids = MODULE_MANIFESTS.map((m) => m.id).sort();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ModuleIdSchema.options].sort());
  });

  it("cada flag sigue la convención MODULE_<ID>", () => {
    for (const manifest of MODULE_MANIFESTS) {
      expect(manifest.flagEnv).toBe(`MODULE_${manifest.id.toUpperCase()}`);
    }
  });

  it("en M1 solo inicio, cuentas y perfil vienen activos", () => {
    const defaults = MODULE_MANIFESTS.filter((m) => m.enabledByDefault).map((m) => m.id).sort();
    expect(defaults).toEqual(["cuentas", "inicio", "perfil"]);
  });
});

describe("isModuleEnabled", () => {
  it("sin variables usa el valor por defecto de cada módulo", () => {
    expect(isModuleEnabled("inicio", {})).toBe(true);
    expect(isModuleEnabled("cuentas", {})).toBe(true);
    expect(isModuleEnabled("perfil", {})).toBe(true);
    expect(isModuleEnabled("analisis", {})).toBe(false);
    expect(isModuleEnabled("renta", {})).toBe(false);
    expect(isModuleEnabled("asistente", {})).toBe(false);
    expect(isModuleEnabled("integraciones", {})).toBe(false);
  });

  it("'true' activa un módulo apagado por defecto", () => {
    expect(isModuleEnabled("renta", { MODULE_RENTA: "true" })).toBe(true);
    expect(isModuleEnabled("analisis", { MODULE_ANALISIS: "true" })).toBe(true);
  });

  it("'false' apaga un módulo activo por defecto", () => {
    expect(isModuleEnabled("inicio", { MODULE_INICIO: "false" })).toBe(false);
    expect(isModuleEnabled("perfil", { MODULE_PERFIL: "false" })).toBe(false);
  });

  it("'false' explícito deja apagado un módulo apagado", () => {
    expect(isModuleEnabled("integraciones", { MODULE_INTEGRACIONES: "false" })).toBe(false);
  });

  it("vacío o solo espacios usa el valor por defecto", () => {
    expect(isModuleEnabled("renta", { MODULE_RENTA: "" })).toBe(false);
    expect(isModuleEnabled("cuentas", { MODULE_CUENTAS: "   " })).toBe(true);
  });

  it("ignora espacios alrededor del valor", () => {
    expect(isModuleEnabled("renta", { MODULE_RENTA: " true " })).toBe(true);
  });

  it("un valor distinto de true o false es error de configuración", () => {
    expect(() => isModuleEnabled("renta", { MODULE_RENTA: "yes" })).toThrow('MODULE_RENTA debe ser "true" o "false"');
    expect(() => isModuleEnabled("inicio", { MODULE_INICIO: "1" })).toThrow("MODULE_INICIO");
    expect(() => isModuleEnabled("renta", { MODULE_RENTA: "TRUE" })).toThrow();
  });

  it("solo mira la variable de su propio módulo", () => {
    expect(isModuleEnabled("renta", { MODULE_ANALISIS: "true" })).toBe(false);
  });
});

describe("getEnabledModules", () => {
  it("sin variables devuelve los de M1 por defecto", () => {
    expect(getEnabledModules({}).map((m) => m.id)).toEqual(["inicio", "cuentas", "perfil"]);
  });

  it("respeta los flags del entorno en el orden del registro", () => {
    const env = { MODULE_RENTA: "true", MODULE_INICIO: "false", MODULE_ASISTENTE: "true" };
    expect(getEnabledModules(env).map((m) => m.id)).toEqual(["cuentas", "renta", "asistente", "perfil"]);
  });

  it("con todos los flags en true devuelve el registro completo", () => {
    const env = Object.fromEntries(MODULE_MANIFESTS.map((m) => [m.flagEnv, "true"]));
    expect(getEnabledModules(env)).toHaveLength(MODULE_MANIFESTS.length);
  });

  it("falla si cualquier flag es inválido", () => {
    expect(() => getEnabledModules({ MODULE_RENTA: "sí" })).toThrow();
  });
});

describe("getManifest", () => {
  it("devuelve el manifiesto del módulo", () => {
    expect(getManifest("renta")).toMatchObject({ id: "renta", name: "Renta", flagEnv: "MODULE_RENTA" });
  });
});
