"use client";

import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { LinoLogo } from "@/shell/logo";

// next es una ruta ya validada (ver safeNextPath). Sin ella, el retorno es la página principal.
export function LoginCard({ configured, failed, next }: { configured: boolean; failed: boolean; next: string | null }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signIn = async () => {
    setPending(true);
    setError(null);
    const result = await authClient.signIn
      .social({ provider: "google", callbackURL: next ?? "/" })
      .catch(() => null);
    if (!result || result.error) {
      setPending(false);
      setError("No pudimos iniciar sesión con Google. Intenta de nuevo.");
    }
  };

  const message = error ?? (failed ? "No pudimos iniciar sesión con Google. Intenta de nuevo." : null);

  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <LinoLogo size={56} />
        <h1 id="login-title">Lino</h1>
        <p className="muted">Tus finanzas personales, en un solo lugar.</p>

        <button type="button" className="btn btn-primary btn-block" onClick={signIn} disabled={!configured || pending}>
          {pending ? "Redirigiendo…" : "Continuar con Google"}
        </button>

        {!configured && <p className="notice">El inicio de sesión todavía no está configurado en este entorno.</p>}
        {message && (
          <p className="error-text" role="alert">
            {message}
          </p>
        )}
      </section>
    </main>
  );
}
