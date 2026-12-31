import type { Metadata } from "next";
import { integrationsEnabled } from "@/server/integrations/guard";
import { PerfilView } from "@/modules/perfil/perfil-view";

export const metadata: Metadata = { title: "Perfil y ajustes" };

// El flag de integraciones lo decide el servidor: la pestaña no recibe datos si el módulo está apagado.
export default function PerfilPage() {
  return <PerfilView integrationsEnabled={integrationsEnabled()} />;
}
