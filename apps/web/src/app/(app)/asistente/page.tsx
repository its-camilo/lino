import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { isModuleEnabled } from "@lino/core";
import { AsistenteView } from "@/modules/asistente/asistente-view";

export const metadata: Metadata = { title: "Asistente" };

// Con MODULE_ASISTENTE apagado, la pantalla no existe. El modo Renta solo aparece con MODULE_RENTA activo.
export default function AsistentePage() {
  if (!isModuleEnabled("asistente", process.env)) notFound();
  return (
    <Suspense fallback={null}>
      <AsistenteView rentaEnabled={isModuleEnabled("renta", process.env)} />
    </Suspense>
  );
}
