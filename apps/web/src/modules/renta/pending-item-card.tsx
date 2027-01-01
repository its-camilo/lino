"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";
import type { TaxCategory, TaxPendingItem, TaxTransactionPatch } from "@lino/contracts";
import { answerTaxPending, errorText } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { TAX_CATEGORY_LABELS, TAX_PENDING_KIND_LABELS } from "@/lib/labels";

const CATEGORIES = Object.keys(TAX_CATEGORY_LABELS) as TaxCategory[];

// Campo del movimiento que corrige cada tipo de pendiente. Los demás tipos se responden solo con texto.
type PatchField = "counterparty" | "description" | "taxCategory";
const FIELD_BY_KIND: Partial<Record<TaxPendingItem["kind"], PatchField>> = {
  income_counterparty: "counterparty",
  missing_description: "description",
  missing_tax_category: "taxCategory",
};

const FIELD_LABEL: Record<PatchField, string> = {
  counterparty: "Contraparte (quién te pagó o a quién le pagaste)",
  description: "Descripción del movimiento",
  taxCategory: "Categoría fiscal",
};

interface PendingItemCardProps {
  item: TaxPendingItem;
  // Llamado tras responder o descartar, para recargar la lista.
  onChanged: () => void;
}

// Un pendiente de Renta: la pregunta, y las acciones de responder, descartar o pasarlo al asistente.
export function PendingItemCard({ item, onChanged }: PendingItemCardProps) {
  const field = FIELD_BY_KIND[item.kind];
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildPatch = (): TaxTransactionPatch | undefined => {
    if (!field || item.entityType !== "transaction") return undefined;
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    if (field === "taxCategory") return { taxCategory: trimmed as TaxCategory };
    if (field === "counterparty") return { counterparty: trimmed };
    return { description: trimmed };
  };

  const resolve = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const patch = buildPatch();
    const text = answer.trim();
    if (text === "" && patch === undefined) {
      setError("Escribe una respuesta o completa el campo del movimiento.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await answerTaxPending(item.id, {
        action: "resolve",
        ...(text === "" ? {} : { answer: text }),
        ...(patch === undefined ? {} : { transaction: patch }),
      });
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async () => {
    setBusy(true);
    setError(null);
    try {
      await answerTaxPending(item.id, { action: "dismiss" });
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="renta-pending">
      <div className="list-main">
        <p className="renta-pending-question">{item.question}</p>
        <small>
          {TAX_PENDING_KIND_LABELS[item.kind]} · Año {item.taxYear ?? "—"} · {formatDateTime(item.createdAt)}
        </small>

        {open ? (
          <form className="renta-pending-form" onSubmit={resolve}>
            {field && item.entityType === "transaction" ? (
              <label className="field">
                <span>{FIELD_LABEL[field]}</span>
                {field === "taxCategory" ? (
                  <select className="input" value={value} onChange={(event) => setValue(event.target.value)}>
                    <option value="">Sin cambio</option>
                    {CATEGORIES.map((category) => (
                      <option key={category} value={category}>
                        {TAX_CATEGORY_LABELS[category]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="input"
                    value={value}
                    maxLength={field === "description" ? 280 : 160}
                    onChange={(event) => setValue(event.target.value)}
                    placeholder="Sin cambio"
                  />
                )}
              </label>
            ) : null}
            <label className="field">
              <span>Respuesta (opcional)</span>
              <textarea
                className="input"
                rows={2}
                maxLength={1000}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
              />
            </label>
            <div className="row">
              <button type="submit" className="btn btn-small btn-primary" disabled={busy}>
                {busy ? "Guardando…" : "Resolver"}
              </button>
              <button type="button" className="btn btn-small" onClick={() => setOpen(false)} disabled={busy}>
                Cancelar
              </button>
            </div>
          </form>
        ) : null}

        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <div className="list-side renta-pending-actions">
        {open ? null : (
          <button type="button" className="btn btn-small btn-primary" onClick={() => setOpen(true)} disabled={busy}>
            Responder
          </button>
        )}
        <button type="button" className="btn btn-small" onClick={dismiss} disabled={busy}>
          Descartar
        </button>
        <Link
          className="btn btn-small"
          href={`/asistente?modo=renta&pregunta=${encodeURIComponent(item.question)}`}
        >
          Resolver con el Asistente
        </Link>
      </div>
    </li>
  );
}
