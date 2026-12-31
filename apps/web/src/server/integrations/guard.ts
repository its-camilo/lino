import { isModuleEnabled, type ModuleEnv } from "@lino/core";
import { ApiError } from "../errors";

// Con MODULE_INTEGRACIONES apagado, las rutas responden 404 como si no existieran.
export function integrationsEnabled(env: ModuleEnv = process.env): boolean {
  return isModuleEnabled("integraciones", env);
}

export function assertIntegrationsEnabled(env: ModuleEnv = process.env): void {
  if (!integrationsEnabled(env)) throw new ApiError(404, "No encontrado");
}
