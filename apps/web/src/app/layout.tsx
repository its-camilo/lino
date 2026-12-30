import type { Metadata } from "next";
import { Nunito } from "next/font/google";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import "@lino/design-tokens/tokens.css";
import "./globals.css";
import { parseTheme, THEME_COOKIE } from "@/lib/theme";

// Solo el tema buckme usa Nunito. Claro y oscuro usan la fuente del sistema (ver globals.css).
const nunito = Nunito({ subsets: ["latin"], variable: "--font-nunito", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Lino", template: "%s · Lino" },
  description: "Finanzas personales: cuentas, CDTs y saldo neto en COP.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // El tema viene de la cookie para pintar el color correcto desde el primer render.
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);

  return (
    <html lang="es-CO" data-theme={theme} className={nunito.variable}>
      <body>{children}</body>
    </html>
  );
}
