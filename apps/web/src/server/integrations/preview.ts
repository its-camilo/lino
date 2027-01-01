import type { IntegrationPreviewDto } from "@/lib/dto";
import type { ProviderSnapshot } from "./types";

// Saldos que ve el usuario. Lo usan "Probar conexión" y la respuesta de sincronizar, así que ambos muestran lo mismo.
// La raíz IBKR no tiene saldo propio: solo se muestra si tiene holdings (como Binance).
export function toIntegrationPreview(snapshot: ProviderSnapshot): IntegrationPreviewDto {
  const previewed = snapshot.root.holdings.length > 0 ? [snapshot.root, ...snapshot.accounts] : snapshot.accounts;
  return {
    provider: snapshot.provider,
    warnings: snapshot.warnings,
    accounts: previewed.map((account) => ({
      name: account.name,
      currency: account.currency,
      ownBalance: account.ownBalance,
      holdings: account.holdings.map((holding) => ({
        assetSymbol: holding.assetSymbol,
        quantity: holding.quantity,
        currency: holding.currency,
        valueLocal: holding.valueLocal,
      })),
    })),
  };
}
