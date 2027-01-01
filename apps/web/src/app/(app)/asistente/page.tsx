import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isModuleEnabled } from "@lino/core";
import { AsistenteView } from "@/modules/asistente/asistente-view";

export const metadata: Metadata = { title: "Asistente" };

// Con MODULE_ASISTENTE apagado, la pantalla no existe.
export default function AsistentePage() {
  if (!isModuleEnabled("asistente", process.env)) notFound();
  return <AsistenteView />;
}
