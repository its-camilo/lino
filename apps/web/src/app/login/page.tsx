import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isAuthConfigured } from "@/server/env";
import { getSessionUser } from "@/server/session";
import { LoginCard } from "@/modules/auth/login-card";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Iniciar sesión" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const configured = isAuthConfigured();
  const { error } = await searchParams;

  // Sin credenciales, la página igual responde 200 y muestra el aviso. No se consulta la sesión.
  if (configured) {
    const user = await getSessionUser(await headers()).catch(() => null);
    if (user) redirect("/");
  }

  return <LoginCard configured={configured} failed={error !== undefined} />;
}
