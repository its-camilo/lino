import type { Metadata } from "next";
import { isModuleEnabled } from "@lino/core";
import { integrationsEnabled } from "@/server/integrations/guard";
import { PerfilView } from "@/modules/perfil/perfil-view";

export const metadata: Metadata = { title: "Perfil y ajustes" };

// Los flags de módulos los decide el servidor: la pestaña no recibe datos si el módulo está apagado.
export default function PerfilPage() {
  return <PerfilView integrationsEnabled={integrationsEnabled()} rentaEnabled={isModuleEnabled("renta", process.env)} />;
}
