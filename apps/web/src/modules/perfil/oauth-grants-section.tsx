"use client";

import { useCallback, useEffect, useState } from "react";
import type { McpScope, OAuthGrantDto } from "@lino/contracts";
import { errorText, listOAuthGrants, revokeOAuthGrant } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";

function permissionLabel(scopes: McpScope[]): string {
  return scopes.includes("lino:write") ? "Lectura y escritura" : "Solo lectura";
}

// Aplicaciones que se conectaron con OAuth. Revocar corta su acceso de inmediato.
export function OAuthGrantsSection() {
  const [grants, setGrants] = useState<OAuthGrantDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    listOAuthGrants()
      .then((data) => {
        if (!cancelled) {
          setGrants(data);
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

  const revoke = async (grant: OAuthGrantDto) => {
    if (!window.confirm(`¿Desconectar «${grant.clientName}»? Deja de tener acceso de inmediato.`)) return;
    setRevokingId(grant.id);
    setNotice(null);
    setActionError(null);
    try {
      await revokeOAuthGrant(grant.id);
      setNotice(`«${grant.clientName}» quedó desconectada.`);
      reload();
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <section className="card" aria-label="Aplicaciones conectadas">
      <p className="card-title">Aplicaciones conectadas (OAuth)</p>
      <p className="muted" style={{ fontSize: 13 }}>
        Asistentes que entraron con tu cuenta de Google y elegiste permisos en la pantalla de consentimiento.
      </p>

      {grants === null && !loadError && <p className="muted">Cargando aplicaciones…</p>}
      {loadError && (
        <p className="error-text" role="alert">
          {loadError}
        </p>
      )}
      {grants !== null && grants.length === 0 && (
        <p className="empty">Ninguna aplicación está conectada con OAuth.</p>
      )}
      {grants !== null && grants.length > 0 && (
        <ul className="list-rows">
          {grants.map((grant) => {
            const active = grant.revokedAt === null;
            return (
              <li key={grant.id}>
                <div className="list-main">
                  <p style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{grant.clientName}</p>
                  <small>
                    {permissionLabel(grant.scopes)} · Autorizada {formatDateTime(grant.createdAt)} ·{" "}
                    {grant.lastUsedAt ? `Último uso ${formatDateTime(grant.lastUsedAt)}` : "Sin uso"}
                  </small>
                </div>
                <div className="list-side">
                  <span className={active ? "badge positive" : "badge neutral"}>
                    {active ? "Conectada" : "Revocada"}
                  </span>
                  {active && (
                    <button
                      type="button"
                      className="btn btn-small btn-danger"
                      disabled={revokingId !== null}
                      onClick={() => revoke(grant)}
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
    </section>
  );
}
