"use client";

import { type FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import type { NativeCurrency, Theme } from "@lino/contracts";
import { authClient } from "@/lib/auth-client";
import { errorText } from "@/lib/api-client";
import { THEME_LABELS } from "@/lib/theme";
import { useSettings } from "@/shell/settings-context";

const THEMES: Theme[] = ["claro", "oscuro", "buckme"];
const CURRENCIES: NativeCurrency[] = ["COP", "USD"];

export function AjustesSection() {
  const { settings, user, update } = useSettings();
  const router = useRouter();
  const [name, setName] = useState(settings.displayName ?? user.name);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Cada cambio se guarda al instante. El nombre se guarda con el botón porque es texto libre.
  const change = async (patch: Parameters<typeof update>[0], label: string) => {
    setError(null);
    setMessage(null);
    try {
      await update(patch);
      setMessage(label);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const saveName = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === "") {
      setError("Escribe un nombre.");
      return;
    }
    setSaving(true);
    await change({ displayName: trimmed }, "Nombre guardado.");
    setSaving(false);
  };

  const signOut = async () => {
    await authClient.signOut().catch(() => undefined);
    router.replace("/login");
    router.refresh();
  };

  return (
    <>
      <section className="card" aria-label="Nombre">
        <form onSubmit={saveName} className="row" style={{ alignItems: "flex-end" }}>
          <label className="field" style={{ flex: "1 1 240px" }}>
            <span>Nombre</span>
            <input className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            Guardar nombre
          </button>
        </form>
      </section>

      <section className="card" aria-label="Tema">
        <p className="card-title">Tema</p>
        <div className="theme-options" role="group" aria-label="Tema">
          {THEMES.map((theme) => (
            <button
              key={theme}
              type="button"
              className="theme-card"
              aria-pressed={settings.theme === theme}
              onClick={() => change({ theme }, `Tema ${THEME_LABELS[theme]} aplicado.`)}
            >
              <div className="theme-preview" data-theme={theme}>
                <div className="swatch-bar" />
                <div className="swatch-card" />
              </div>
              <span className="theme-card-label">{THEME_LABELS[theme]}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="card" aria-label="Ajustes">
        <div className="setting-row">
          <div>
            <p style={{ fontWeight: 600 }}>Moneda nativa</p>
            <p className="muted" style={{ fontSize: 13 }}>Los totales se muestran en esta moneda.</p>
          </div>
          <div className="segmented" role="group" aria-label="Moneda nativa">
            {CURRENCIES.map((currency) => (
              <button
                key={currency}
                type="button"
                aria-pressed={settings.nativeCurrency === currency}
                onClick={() => change({ nativeCurrency: currency }, `Moneda ${currency} aplicada.`)}
              >
                {currency}
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <p style={{ fontWeight: 600 }}>Ocultar saldos</p>
            <p className="muted" style={{ fontSize: 13 }}>Muestra puntos en lugar de montos.</p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={settings.hideBalances}
              aria-label="Ocultar saldos"
              onChange={(e) => change({ hideBalances: e.target.checked }, e.target.checked ? "Saldos ocultos." : "Saldos visibles.")}
            />
            <span />
          </label>
        </div>

        <div className="setting-row">
          <div>
            <p style={{ fontWeight: 600 }}>Pedir confirmación antes de que la IA escriba</p>
            <p className="muted" style={{ fontSize: 13 }}>
              Cuando está activo, las escrituras externas quedan en Pendientes para aprobarlas.
            </p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={settings.aiConfirmWrites}
              aria-label="Pedir confirmación antes de que la IA escriba"
              onChange={(e) =>
                change(
                  { aiConfirmWrites: e.target.checked },
                  e.target.checked ? "Confirmación activada." : "Confirmación desactivada. La IA escribe directo.",
                )
              }
            />
            <span />
          </label>
        </div>
      </section>

      {message && (
        <p className="muted" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}

      <div>
        <button type="button" className="btn btn-danger" onClick={signOut}>
          Cerrar sesión
        </button>
      </div>
    </>
  );
}
