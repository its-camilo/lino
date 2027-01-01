import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { isModuleEnabled } from "@lino/core";
import { getDb, withUserContext } from "@lino/db";
import { AppShell } from "@/shell/app-shell";
import { SettingsProvider } from "@/shell/settings-context";
import { getSessionUser } from "@/server/session";
import { getSettings } from "@/server/settings";
import { countOpenTaxPendings } from "@/server/renta";

export const dynamic = "force-dynamic";

// Rutas autenticadas: sin sesión, al login.
export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser(await headers());
  if (!user) redirect("/login");

  const settings = await withUserContext(getDb(), user.id, (tx) =>
    getSettings(tx, user.id, { name: user.name, image: user.image }),
  );
  const showAnalisis = isModuleEnabled("analisis", process.env);
  const showAsistente = isModuleEnabled("asistente", process.env);
  const showRenta = isModuleEnabled("renta", process.env);
  const rentaOpenCount = showRenta
    ? await withUserContext(getDb(), user.id, (tx) => countOpenTaxPendings(tx, user.id))
    : 0;

  return (
    <SettingsProvider
      initialSettings={settings}
      user={{ name: user.name, email: user.email, image: user.image }}
    >
      <AppShell
        showAnalisis={showAnalisis}
        showAsistente={showAsistente}
        showRenta={showRenta}
        rentaOpenCount={rentaOpenCount}
      >
        {children}
      </AppShell>
    </SettingsProvider>
  );
}
