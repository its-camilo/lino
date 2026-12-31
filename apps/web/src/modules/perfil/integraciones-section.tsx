"use client";

import { type FormEvent, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { McpScope, McpTokenDto } from "@lino/contracts";
import { createMcpToken, errorText, listMcpTokens, revokeMcpToken } from "@/lib/api-client";
import type { CreatedMcpTokenDto } from "@/lib/dto";
import { formatDateTime } from "@/lib/format";
import { IntegracionesCards } from "./integraciones-cards";
import { OAuthGrantsSection } from "./oauth-grants-section";

// Dirección de producción. Antes de montar la pestaña se usa el origen real de la página.
const PRODUCTION_MCP_URL = "https://lino-finanzas.vercel.app/api/mcp";

type Access = "read" | "write";

const ACCESS_OPTIONS: Record<Access, { label: string; scopes: McpScope[]; help: string }> = {
  read: {
    label: "Solo lectura",
    scopes: ["lino:read"],
    help: "Puede consultar tus cuentas, movimientos y saldos. No cambia nada.",
  },
  write: {
    label: "Lectura y escritura",
    scopes: ["lino:read", "lino:write"],
    help: "Además puede crear y editar datos de Lino. Con la confirmación activa, cada escritura queda en Pendientes.",
  },
};

function subscribeNothing(): () => void {
  return () => undefined;
}

function currentMcpUrl(): string {
  return `${window.location.origin}/api/mcp`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function scopeLabel(scopes: McpScope[]): string {
  return scopes.includes("lino:write") ? ACCESS_OPTIONS.write.label : ACCESS_OPTIONS.read.label;
}

export function IntegracionesSection({ integrationsEnabled }: { integrationsEnabled: boolean }) {
  const serverUrl = useSyncExternalStore(subscribeNothing, currentMcpUrl, () => PRODUCTION_MCP_URL);
  const [tokens, setTokens] = useState<McpTokenDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [access, setAccess] = useState<Access>("read");
  const [creating, setCreating] = useState(false);
  // El token en claro vive solo en este estado. Al cerrar el recuadro desaparece para siempre.
  const [created, setCreated] = useState<CreatedMcpTokenDto | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [version, setVersion] = useState(0);
  const reloadTokens = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    listMcpTokens()
      .then((data) => {
        if (!cancelled) {
          setTokens(data);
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

  const copyUrl = async () => {
    const ok = await copyText(serverUrl);
    setNotice(ok ? "URL copiada." : "No pudimos copiar la URL. Selecciónala y cópiala a mano.");
  };

  const copyToken = async () => {
    if (!created) return;
    const ok = await copyText(created.token);
    setNotice(ok ? "Token copiado." : "No pudimos copiar el token. Selecciónalo y cópialo a mano.");
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = label.trim();
    if (trimmed === "") {
      setActionError("Ponle un nombre al token, por ejemplo «Claude en mi Mac».");
      return;
    }
    setCreating(true);
    setNotice(null);
    setActionError(null);
    try {
      const result = await createMcpToken({ label: trimmed, scopes: ACCESS_OPTIONS[access].scopes });
      setCreated(result);
      setLabel("");
      reloadTokens();
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (token: McpTokenDto) => {
    if (!window.confirm(`¿Revocar «${token.label}»? Deja de funcionar de inmediato y no se puede reactivar.`)) return;
    setRevokingId(token.id);
    setNotice(null);
    setActionError(null);
    try {
      await revokeMcpToken(token.id);
      setNotice(`Token «${token.label}» revocado.`);
      reloadTokens();
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <>
      <section className="card" aria-label="Servidor MCP">
        <p className="card-title">Servidor MCP de Lino</p>
        <p className="muted" style={{ fontSize: 13 }}>
          Pega esta URL en tu asistente. Usa transporte Streamable HTTP. Puedes conectarlo con un token personal o con OAuth, donde el asistente te lleva a iniciar sesión.
        </p>
        <div className="row" style={{ marginTop: 12 }}>
          <code className="code-block" style={{ flex: "1 1 260px" }}>
            {serverUrl}
          </code>
          <button type="button" className="btn" onClick={copyUrl}>
            Copiar URL
          </button>
        </div>
      </section>

      <section className="card" aria-label="Crear token">
        <p className="card-title">Tokens del MCP de Lino</p>

        {created && (
          <div className="token-box" role="region" aria-label="Token nuevo">
            <p style={{ fontWeight: 650 }}>Token de «{created.mcpToken.label}»</p>
            <p className="token-warning">Guárdalo ahora; no se volverá a mostrar.</p>
            <code className="code-block">{created.token}</code>
            <div className="row">
              <button type="button" className="btn btn-primary btn-small" onClick={copyToken}>
                Copiar token
              </button>
              <button type="button" className="btn btn-small" onClick={() => setCreated(null)}>
                Ya lo guardé
              </button>
            </div>
          </div>
        )}

        <form onSubmit={create} className="form-stack" style={{ marginTop: created ? 18 : 0 }}>
          <label className="field">
            <span>Nombre del token</span>
            <input
              className="input"
              maxLength={80}
              placeholder="Claude en mi Mac"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>

          <div className="field">
            <span>Permisos</span>
            <div className="segmented" role="group" aria-label="Permisos del token">
              {(Object.keys(ACCESS_OPTIONS) as Access[]).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={access === option}
                  onClick={() => setAccess(option)}
                >
                  {ACCESS_OPTIONS[option].label}
                </button>
              ))}
            </div>
            <small className="muted" style={{ fontSize: 13 }}>{ACCESS_OPTIONS[access].help}</small>
          </div>

          <div>
            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? "Creando…" : "Crear token"}
            </button>
          </div>
        </form>

        <div style={{ marginTop: 22 }}>
          <p className="card-title">Tus tokens</p>
          {tokens === null && !loadError && <p className="muted">Cargando tokens…</p>}
          {loadError && (
            <p className="error-text" role="alert">
              {loadError}
            </p>
          )}
          {tokens !== null && tokens.length === 0 && (
            <p className="empty">Aún no tienes tokens. Crea uno para conectar un asistente.</p>
          )}
          {tokens !== null && tokens.length > 0 && (
            <ul className="list-rows">
              {tokens.map((token) => {
                const active = token.revokedAt === null;
                return (
                  <li key={token.id}>
                    <div className="list-main">
                      <p style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{token.label}</p>
                      <small>
                        {token.tokenPrefix}… · {scopeLabel(token.scopes)} ·{" "}
                        {token.lastUsedAt ? `Último uso ${formatDateTime(token.lastUsedAt)}` : "Sin uso"}
                      </small>
                    </div>
                    <div className="list-side">
                      <span className={active ? "badge positive" : "badge neutral"}>
                        {active ? "Activo" : "Revocado"}
                      </span>
                      {active && (
                        <button
                          type="button"
                          className="btn btn-small btn-danger"
                          disabled={revokingId !== null}
                          onClick={() => revoke(token)}
                        >
                          Revocar
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <OAuthGrantsSection />

      {integrationsEnabled && <IntegracionesCards />}

      {notice && (
        <p className="muted" role="status">
          {notice}
        </p>
      )}
      {actionError && (
        <p className="error-text" role="alert">
          {actionError}
        </p>
      )}
    </>
  );
}
