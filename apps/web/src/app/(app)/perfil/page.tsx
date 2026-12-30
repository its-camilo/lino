import type { Metadata } from "next";
import { PerfilView } from "@/modules/perfil/perfil-view";

export const metadata: Metadata = { title: "Perfil y ajustes" };

export default function PerfilPage() {
  return <PerfilView />;
}
