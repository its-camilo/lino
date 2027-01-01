"use client";

import { useState } from "react";
import type { PendingWriteDto, TaxPendingItem } from "@lino/contracts";
import { approvePendingWrite, errorText, rejectPendingWrite } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { ACTOR_TYPE_LABELS, toolLabel } from "@/lib/labels";
import { PendingItemCard } from "@/modules/renta/pending-item-card";

const RECENT_LIMIT = 5;

interface PendientesSectionProps {
  // null mientras carga la lista.
  writes: PendingWriteDto[] | null;
  error: string | null;
  onChanged: () => void;
  // Pendientes de Renta abiertos. Null si el módulo Renta está apagado o la lista aún carga.
  taxItems?: TaxPendingItem[] | null;
  taxError?: string | null;
  onTaxChanged?: () => void;
}

export function PendientesSection({
  writes,
  error,
  onChanged,
  taxItems = null,
  taxError = null,
  onTaxChanged,
}: PendientesSectionProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const taxSection =
    taxItems !== null || taxError !== null ? (
      <section className="card" aria-label="Pendientes de Renta">
        <p className="card-title">Declaración de renta</p>
        {taxError ? (
          <p className="error-text" role="alert">
            {taxError}
          </p>
        ) : null}
        {taxItems && taxItems.length === 0 ? (
          <p className="empty">No tienes pendientes de renta. Aparecen cuando falta un dato para el borrador.</p>
        ) : null}
        {taxItems && taxItems.length > 0 ? (
          <ul className="list-rows">
            {taxItems.map((item) => (
              <PendingItemCard key={item.id} item={item} onChanged={() => onTaxChanged?.()} />
            ))}
          </ul>
        ) : null}
      </section>
    ) : null;

  if (writes === null) {
    return (
      <>
        {taxSection}
        <section className="card">
          {error ? (
            <p className="error-text" role="alert">{error}</p>
          ) : (
            <p className="muted">Cargando propuestas…</p>
          )}
        </section>
      </>
    );
  }

  const open = writes.filter((write) => write.status === "pending");
  const recent = writes.filter((write) => write.status !== "pending").slice(0, RECENT_LIMIT);

  const decide = async (proposal: PendingWriteDto, action: "approve" | "reject") => {
    setBusyId(proposal.id);
    setMessage(null);
    setActionError(null);
    try {
      if (action === "approve") {
        await approvePendingWrite(proposal.id);
        setMessage("Propuesta aprobada. Quedó registrada en la Bitácora.");
      } else {
        await rejectPendingWrite(proposal.id);
        setMessage("Propuesta rechazada. Los saldos no cambiaron.");
      }
    } catch (err) {
      // Un 409 significa que otro cliente ya la resolvió. La lista se recarga para mostrar el estado real.
      setActionError(errorText(err));
    } finally {
      onChanged();
      setBusyId(null);
    }
  };

  return (
    <>
      {taxSection}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <section className="card" aria-label="Propuestas pendientes">
        <p className="card-title">Por revisar</p>
        {open.length === 0 ? (
          <p className="empty">
            No hay propuestas pendientes. Aparecen aquí cuando un asistente quiere escribir en Lino y tienes activa la
            confirmación en Ajustes.
          </p>
        ) : (
          <ul className="list-rows">
            {open.map((proposal) => (
              <li key={proposal.id}>
                <div className="list-main">
                  <p style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{proposal.summary}</p>
                  <small>
                    {toolLabel(proposal.toolName)} · Propuesta por {proposal.actorLabel} ·{" "}
                    {formatDateTime(proposal.createdAt)}
                  </small>
                </div>
                <div className="list-side">
                  <button
                    type="button"
                    className="btn btn-small btn-primary"
                    disabled={busyId !== null}
                    onClick={() => decide(proposal, "approve")}
                  >
                    Aprobar
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    disabled={busyId !== null}
                    onClick={() => decide(proposal, "reject")}
                  >
                    Rechazar
                  </button>
                </div>
              </li>
            ))}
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

      {recent.length > 0 && (
        <section className="card" aria-label="Decisiones recientes">
          <p className="card-title">Decisiones recientes</p>
          <ul className="list-rows">
            {recent.map((proposal) => (
              <li key={proposal.id}>
                <div className="list-main">
                  <p style={{ overflowWrap: "anywhere" }}>{proposal.summary}</p>
                  <small>
                    {ACTOR_TYPE_LABELS[proposal.actorType] ?? proposal.actorType} · {proposal.actorLabel} ·{" "}
                    {proposal.decidedAt ? formatDateTime(proposal.decidedAt) : "—"}
                  </small>
                </div>
                <div className="list-side">
                  <span className={proposal.status === "approved" ? "badge positive" : "badge neutral"}>
                    {proposal.status === "approved" ? "Aprobada" : "Rechazada"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
