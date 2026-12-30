"use client";

import { formatMoney } from "@/lib/format";
import { useSettings } from "./settings-context";

// Monto con formato es-CO. Con "ocultar saldos" activo muestra puntos en lugar del valor.
export function Money({
  value,
  currency,
  signed = false,
  className,
}: {
  value: string;
  currency: string;
  signed?: boolean;
  className?: string;
}) {
  const { settings } = useSettings();
  if (settings.hideBalances) {
    return <span className={className} aria-label="Saldo oculto">••••••</span>;
  }
  return <span className={className}>{formatMoney(value, currency, { signed })}</span>;
}
