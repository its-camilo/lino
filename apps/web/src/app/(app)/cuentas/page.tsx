import type { Metadata } from "next";
import { CuentasView } from "@/modules/cuentas/cuentas-view";

export const metadata: Metadata = { title: "Cuentas" };

export default function CuentasPage() {
  return <CuentasView />;
}
