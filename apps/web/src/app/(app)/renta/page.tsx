import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isModuleEnabled } from "@lino/core";
import { RentaView } from "@/modules/renta/renta-view";

export const metadata: Metadata = { title: "Declaración de renta" };

// Con MODULE_RENTA apagado, la pantalla no existe.
export default function RentaPage() {
  if (!isModuleEnabled("renta", process.env)) notFound();
  return <RentaView />;
}
