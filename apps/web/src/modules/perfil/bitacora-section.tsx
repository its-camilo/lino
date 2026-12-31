"use client";

import { useCallback, useEffect, useState } from "react";
import type { AuditLogDto } from "@lino/contracts";
import { ApiClientError, errorText, listAuditLogs, newIdempotencyKey, revertAuditEntry } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { ACTOR_TYPE_LABELS, AUDIT_ENTITY_LABELS, REVERTIBLE_TOOLS, toolLabel } from "@/lib/labels";

const LIMIT = 50;

// Una entrada se puede revertir si está activa, su herramienta tiene reversión y no es una reversión.
function canRevert(entry: AuditLogDto): boolean {
  return (
    entry.revertedAt === null &&
    entry.toolName !== null &&
    entry.toolName !== "audit.revert" &&
    REVERTIBLE_TOOLS.has(entry.toolName)
  );
}

// El 409 del servidor explica por qué no se pudo (ya revertida, movimientos que dependen de la cuenta, etc.).
function revertErrorText(error: unknown): string {
  if (error instanceof ApiClientError && error.status === 409) {
    return `No se pudo revertir: ${error.message}`;
  }
  return errorText(error);
}

function entityText(entry: AuditLogDto): string {
  const entity = AUDIT_ENTITY_LABELS[entry.entityType] ?? entry.entityType;
  return entry.entityId ? `${entity} ${entry.entityId.slice(0, 8)}` : entity;
}

export function BitacoraSection() {
  const [entries, setEntries] = useState<AuditLogDto[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    listAuditLogs(LIMIT)
      .then((data) => {
        if (!cancelled) {
          setEntries(data);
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

  const revert = async (entry: AuditLogDto) => {
    setRevertingId(entry.id);
    setMessage(null);
    setActionError(null);
    try {
      await revertAuditEntry(entry.id, newIdempotencyKey());
      setMessage(`Revertido: ${toolLabel(entry.toolName)}. La reversión quedó registrada en la Bitácora.`);
    } catch (err) {
      setActionError(revertErrorText(err));
    } finally {
      // Se recarga siempre para que la lista refleje el estado real, también después de un 409.
      reload();
      setRevertingId(null);
    }
  };

  if (entries === null) {
    return (
      <section className="card">
        {loadError ? (
          <p className="error-text" role="alert">{loadError}</p>
        ) : (
          <p className="muted">Cargando la bitácora…</p>
        )}
      </section>
    );
  }

  return (
    <>
      {loadError && (
        <p className="error-text" role="alert">
          {loadError}
        </p>
      )}

      <section className="card" aria-label="Bitácora">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
          <p className="card-title" style={{ marginBottom: 0 }}>
            Últimas {LIMIT} acciones
          </p>
          <button type="button" className="btn btn-small" onClick={reload} disabled={revertingId !== null}>
            Actualizar
          </button>
        </div>

        {entries.length === 0 ? (
          <p className="empty">Todavía no hay acciones registradas.</p>
        ) : (
          <ul className="list-rows">
            {entries.map((entry) => {
              const reverted = entry.revertedAt !== null;
              return (
                <li key={entry.id}>
                  <div className="list-main">
                    <p style={{ fontWeight: 600 }}>{toolLabel(entry.toolName)}</p>
                    <small>
                      {entry.actorLabel ?? ACTOR_TYPE_LABELS[entry.actorType] ?? entry.actorType} · {entityText(entry)} ·{" "}
                      {formatDateTime(entry.createdAt)}
                    </small>
                  </div>
                  <div className="list-side">
                    <span className={reverted ? "badge neutral" : "badge"}>{reverted ? "Revertida" : "Activa"}</span>
                    {canRevert(entry) && (
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={revertingId !== null}
                        onClick={() => revert(entry)}
                      >
                        {revertingId === entry.id ? "Revirtiendo…" : "Revertir"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {message && (
        <p className="muted" role="status">
          {message}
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
