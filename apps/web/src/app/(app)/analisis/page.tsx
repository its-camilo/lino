import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isModuleEnabled } from "@lino/core";
import { AnalisisView } from "@/modules/analisis/analisis-view";
import { CreditScoreSection } from "@/modules/analisis/credit-score-section";

export const metadata: Metadata = { title: "Análisis" };

// Con MODULE_ANALISIS apagado, la pantalla no existe.
export default function AnalisisPage() {
  if (!isModuleEnabled("analisis", process.env)) notFound();
  return (
    <>
      <AnalisisView />
      <CreditScoreSection />
    </>
  );
}
