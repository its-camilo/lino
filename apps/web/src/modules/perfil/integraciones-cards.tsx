"use client";

import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { IntegrationAccountDto, IntegrationProvider, IntegrationStatusDto } from "@lino/contracts";
import {
  deleteIntegration,
  errorText,
  listIntegrationAccounts,
  listIntegrations,
  newIdempotencyKey,
  renameIntegrationAccount,
  saveIntegration,
  syncIntegration,
  testIntegration,
} from "@/lib/api-client";
import type { IntegrationPreviewDto } from "@/lib/dto";
import { formatDateOnly, formatDateTime, formatMoney, formatNumber } from "@/lib/format";

// Instrucciones cortas. El detalle completo está en la documentación de cada proveedor.
const COPY: Record<IntegrationProvider, { title: string; steps: string[] }> = {
  binance: {
    title: "Binance",
    steps: [
      "En Binance, entra a Gestión de API y crea una clave generada por el sistema.",
      "En Editar restricciones, deja marcado solo Enable Reading. Lino rechaza una clave con retiros, transferencias, trading o futuros.",
      "No restrinjas la clave por IP: Lino corre en Vercel, que no tiene IP fija.",
    ],
  },
  ibkr: {
    title: "Interactive Brokers",
    steps: [
      "En Client Portal (desde el navegador), abre Performance & Reports → Flex Queries → Flex Web Service Configuration y genera un token. Vence en máximo un año.",
      "Crea una Activity Flex Query en XML con todas las cuentas y las secciones Open Positions, Cash Report y Net Asset Value (NAV) in Base. Copia su Query ID.",
      "El token solo descarga reportes. No opera ni mueve dinero.",
    ],
  },
};

const DEFAULT_DECIMALS = 8;

// Portafolios de IBKR con nombre editable. Se monta de nuevo tras cada sincronización (ver ProviderCard).
function PortfolioNames() {
  const [accounts, setAccounts] = useState<IntegrationAccountDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listIntegrationAccounts("ibkr")
      .then((data) => {
        if (!cancelled) setAccounts(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const rename = async (account: IntegrationAccountDto) => {
    const name = (drafts[account.id] ?? account.name).trim();
    if (name === "") {
      setError("El nombre no puede quedar vacío.");
      return;
    }
    setSavingId(account.id);
    setNotice(null);
    setError(null);
    try {
      const updated = await renameIntegrationAccount("ibkr", account.id, name, newIdempotencyKey());
      setAccounts((prev) => prev?.map((item) => (item.id === updated.id ? updated : item)) ?? null);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[account.id];
        return next;
      });
      setNotice("Nombre guardado. La próxima sincronización lo respeta.");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSavingId(null);
    }
  };

  if (loadError) {
    return (
      <p className="error-text" role="alert" style={{ marginTop: 12 }}>
        {loadError}
      </p>
    );
  }
  if (accounts === null) return <p className="muted" style={{ marginTop: 12 }}>Cargando portafolios…</p>;

  return (
    <div style={{ marginTop: 16 }}>
      <p className="card-title">Portafolios</p>
      <p className="muted" style={{ fontSize: 13 }}>
        Ponle un nombre a cada portafolio para reconocerlo. El nombre no cambia la referencia de IBKR ni los saldos.
      </p>
      {accounts.length === 0 && <p className="empty">Aún no hay portafolios. Sincroniza para leerlos de IBKR.</p>}
      {accounts.length > 0 && (
        <ul className="list-rows">
          {accounts.map((account) => (
            <li key={account.id}>
              <div className="list-main">
                <p style={{ fontWeight: 600 }}>{account.name}</p>
                <small>
                  {account.externalRef} · {formatMoney(account.ownBalance, account.currency)}
                </small>
              </div>
              <div className="list-side row">
                <input
                  className="input"
                  aria-label={`Nombre de ${account.externalRef}`}
                  maxLength={80}
                  value={drafts[account.id] ?? account.name}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [account.id]: e.target.value }))}
                />
                <button type="button" className="btn btn-small" disabled={savingId !== null} onClick={() => rename(account)}>
                  {savingId === account.id ? "Guardando…" : "Guardar nombre"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {notice && (
        <p className="muted" role="status" style={{ marginTop: 8, fontSize: 13 }}>
          {notice}
        </p>
      )}
      {error && (
        <p className="error-text" role="alert" style={{ marginTop: 8 }}>
          {error}
        </p>
      )}
    </div>
  );
}

function ProviderCard({ status, onChanged }: { status: IntegrationStatusDto; onChanged: () => void }) {
  const provider = status.provider;
  const copy = COPY[provider];

  // Los campos secretos arrancan vacíos y se vacían al guardar. Nunca muestran valores guardados.
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [token, setToken] = useState("");
  const [queryId, setQueryId] = useState("");
  const [expiresAt, setExpiresAt] = useState("");

  const [busy, setBusy] = useState<"save" | "test" | "sync" | "delete" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // El error de guardar va junto al botón Guardar, no con los de las demás acciones.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [preview, setPreview] = useState<IntegrationPreviewDto | null>(null);

  const canSave = provider === "binance" ? apiKey.trim() !== "" && apiSecret.trim() !== "" : token.trim() !== "" && queryId.trim() !== "";
  const keyLabel = provider === "binance" ? "Clave" : "Token";

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy("save");
    setNotice(null);
    setSaveError(null);
    setWarnings([]);
    try {
      if (provider === "binance") {
        await saveIntegration("binance", { apiKey: apiKey.trim(), apiSecret: apiSecret.trim(), idempotencyKey: newIdempotencyKey() });
      } else {
        await saveIntegration("ibkr", {
          token: token.trim(),
          queryId: queryId.trim(),
          expiresAt: expiresAt === "" ? null : expiresAt,
          idempotencyKey: newIdempotencyKey(),
        });
      }
      setApiKey("");
      setApiSecret("");
      setToken("");
      setQueryId("");
      setExpiresAt("");
      setPreview(null);
      setNotice(`${copy.title} verificado y guardado. Sincroniza cuando quieras.`);
      onChanged();
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy("test");
    setNotice(null);
    setError(null);
    setWarnings([]);
    try {
      const result = await testIntegration(provider);
      setPreview(result);
      setNotice("Conexión correcta. Estos son los saldos que leímos. No guardamos nada.");
    } catch (err) {
      setPreview(null);
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const sync = async () => {
    setBusy("sync");
    setNotice(null);
    setError(null);
    // Se borra lo anterior: si la sincronización falla, no queda a la vista una lista vieja.
    setPreview(null);
    setWarnings([]);
    try {
      const result = await syncIntegration(provider);
      // Con preview, los avisos van dentro de "Saldos leídos". Sin preview (reintento), se muestran aquí.
      setPreview(result.preview);
      setWarnings(result.preview ? [] : result.warnings);
      setNotice(`Sincronizado: ${result.accounts} cuentas y ${result.holdings} holdings.`);
      onChanged();
    } catch (err) {
      setError(errorText(err));
      onChanged();
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!window.confirm(`¿Borrar la conexión con ${copy.title}? Sus cuentas quedan archivadas con su último saldo.`)) return;
    setBusy("delete");
    setNotice(null);
    setError(null);
    try {
      const result = await deleteIntegration(provider, newIdempotencyKey());
      setPreview(null);
      setWarnings([]);
      setNotice(`Conexión borrada. ${result.archivedAccounts} cuentas archivadas.`);
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const disabled = busy !== null;

  return (
    <section className="card" aria-label={`Integración con ${copy.title}`}>
      <p className="card-title">{copy.title}</p>
      <ol className="muted" style={{ fontSize: 13, paddingLeft: 18, display: "grid", gap: 4 }}>
        {copy.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>

      <div style={{ marginTop: 12, display: "grid", gap: 4 }}>
        {status.configured ? (
          <>
            <p>
              {keyLabel}: ····{status.keyHint}
            </p>
            <p className="muted" style={{ fontSize: 13 }}>
              Última sincronización: {status.lastSyncAt ? formatDateTime(status.lastSyncAt) : "nunca"}
            </p>
            {status.expiresAt && (
              <p className="muted" style={{ fontSize: 13 }}>
                Vence: {formatDateOnly(status.expiresAt)}
              </p>
            )}
            {status.expiresSoon && (
              <p className="error-text" role="alert">
                El token vence en 30 días o menos. Genera uno nuevo y guárdalo aquí.
              </p>
            )}
            {status.lastError && (
              <p className="error-text" role="alert">
                Último error: {status.lastError}
              </p>
            )}
          </>
        ) : (
          <p className="muted">Sin conectar.</p>
        )}
      </div>

      <form onSubmit={save} className="form-stack" style={{ marginTop: 14 }}>
        {provider === "binance" ? (
          <>
            <label className="field">
              <span>API key</span>
              <input
                className="input"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </label>
            <label className="field">
              <span>API secret</span>
              <input
                className="input"
                type="password"
                autoComplete="off"
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <label className="field">
              <span>Token Flex</span>
              <input
                className="input"
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Query ID</span>
              <input
                className="input"
                inputMode="numeric"
                autoComplete="off"
                value={queryId}
                onChange={(e) => setQueryId(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Vencimiento del token (opcional)</span>
              <input className="input" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
            </label>
          </>
        )}
        <div>
          <button type="submit" className="btn btn-primary" disabled={disabled || !canSave}>
            {busy === "save" ? "Verificando…" : "Guardar"}
          </button>
          {saveError && (
            <p className="error-text" role="alert" style={{ marginTop: 8 }}>
              {saveError}
            </p>
          )}
        </div>
      </form>

      <div className="row" style={{ marginTop: 12 }}>
        <button type="button" className="btn" disabled={disabled || !status.configured} onClick={test}>
          {busy === "test" ? "Probando…" : "Probar conexión"}
        </button>
        <button type="button" className="btn" disabled={disabled || !status.configured} onClick={sync}>
          {busy === "sync" ? "Sincronizando…" : "Sincronizar ahora"}
        </button>
        <button type="button" className="btn btn-danger" disabled={disabled || !status.configured} onClick={remove}>
          {busy === "delete" ? "Borrando…" : "Borrar"}
        </button>
      </div>

      {provider === "ibkr" && status.configured && <PortfolioNames key={status.lastSyncAt ?? "sin-sincronizar"} />}

      {notice && (
        <p className="muted" role="status" style={{ marginTop: 12 }}>
          {notice}
        </p>
      )}
      {warnings.map((warning) => (
        <p key={warning} className="muted" style={{ fontSize: 13 }}>
          Aviso: {warning}
        </p>
      ))}
      {error && (
        <p className="error-text" role="alert" style={{ marginTop: 12 }}>
          {error}
        </p>
      )}

      {preview && (
        <div style={{ marginTop: 16 }}>
          <p className="card-title">Saldos leídos</p>
          {preview.warnings.map((warning) => (
            <p key={warning} className="muted" style={{ fontSize: 13 }}>
              Aviso: {warning}
            </p>
          ))}
          {preview.accounts.length === 0 && <p className="empty">No encontramos saldos con cantidad.</p>}
          {preview.accounts.map((account) => (
            <div key={account.name} style={{ marginTop: 10 }}>
              <p style={{ fontWeight: 600 }}>
                {account.name} · {formatMoney(account.ownBalance, account.currency)}
              </p>
              <ul className="list-rows">
                {account.holdings.map((holding) => (
                  <li key={`${account.name}-${holding.assetSymbol}`}>
                    <div className="list-main">
                      <p>{holding.assetSymbol}</p>
                      <small>{formatNumber(holding.quantity, DEFAULT_DECIMALS)}</small>
                    </div>
                    <div className="list-side">
                      {holding.valueLocal === null ? (
                        <span className="muted">Sin precio</span>
                      ) : (
                        formatMoney(holding.valueLocal, holding.currency)
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// Tarjetas de Binance e IBKR. Solo se montan si MODULE_INTEGRACIONES está activo (lo decide el servidor).
export function IntegracionesCards() {
  const [statuses, setStatuses] = useState<IntegrationStatusDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    listIntegrations()
      .then((data) => {
        if (!cancelled) {
          setStatuses(data);
          setLoadError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  return (
    <>
      {statuses === null && !loadError && <p className="muted">Cargando integraciones…</p>}
      {loadError && (
        <p className="error-text" role="alert">
          {loadError}
        </p>
      )}
      {statuses?.map((status) => (
        <ProviderCard key={status.provider} status={status} onChanged={reload} />
      ))}
    </>
  );
}
