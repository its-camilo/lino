import type { Metadata } from "next";
import { InicioView } from "@/modules/inicio/inicio-view";

export const metadata: Metadata = { title: "Inicio" };

export default function InicioPage() {
  return <InicioView />;
}
