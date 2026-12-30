import type { ModuleId, ModuleManifest } from "@lino/contracts";

// Registro único de módulos. Cada módulo se activa con su flag MODULE_<ID> (ver .env.example).
// En M1, inicio, cuentas y perfil vienen activos; el resto, apagados.
export const MODULE_MANIFESTS: readonly ModuleManifest[] = [
  { id: "inicio", name: "Inicio", flagEnv: "MODULE_INICIO", enabledByDefault: true },
  { id: "cuentas", name: "Cuentas", flagEnv: "MODULE_CUENTAS", enabledByDefault: true },
  { id: "analisis", name: "Análisis", flagEnv: "MODULE_ANALISIS", enabledByDefault: false },
  { id: "renta", name: "Renta", flagEnv: "MODULE_RENTA", enabledByDefault: false },
  { id: "asistente", name: "Asistente", flagEnv: "MODULE_ASISTENTE", enabledByDefault: false },
  { id: "integraciones", name: "Integraciones", flagEnv: "MODULE_INTEGRACIONES", enabledByDefault: false },
  { id: "perfil", name: "Perfil", flagEnv: "MODULE_PERFIL", enabledByDefault: true },
];

export type ModuleEnv = Readonly<Record<string, string | undefined>>;

export function getManifest(id: ModuleId): ModuleManifest {
  const manifest = MODULE_MANIFESTS.find((m) => m.id === id);
  if (!manifest) throw new Error(`Módulo no registrado: ${id}`);
  return manifest;
}

// Vacío o no definido: valor por defecto del módulo. "true" o "false": explícito.
// Cualquier otro valor es un error de configuración y se reporta en vez de adivinarlo.
export function isModuleEnabled(id: ModuleId, env: ModuleEnv): boolean {
  const manifest = getManifest(id);
  const raw = env[manifest.flagEnv]?.trim();

  if (raw === undefined || raw === "") return manifest.enabledByDefault;
  if (raw === "true") return true;
  if (raw === "false") return false;

  throw new Error(`${manifest.flagEnv} debe ser "true" o "false", no "${raw}"`);
}

export function getEnabledModules(env: ModuleEnv): ModuleManifest[] {
  return MODULE_MANIFESTS.filter((m) => isModuleEnabled(m.id, env));
}
