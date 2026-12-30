"use client";

import { type FormEvent, useState } from "react";
import type { Account, TransactionType } from "@lino/contracts";
import { apiRequest, errorText, newIdempotencyKey } from "@/lib/api-client";
import { normalizeDecimalInput } from "@/lib/format";
import { TYPE_LABELS } from "@/lib/labels";
import { Modal } from "@/shell/modal";

const FROM_TYPES: ReadonlySet<TransactionType> = new Set<TransactionType>(["expense", "fee", "transfer"]);
const TO_TYPES: ReadonlySet<TransactionType> = new Set<TransactionType>(["income", "yield", "transfer", "valuation_adjustment"]);

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function TransactionForm({
  accounts,
  onClose,
  onSaved,
}: {
  accounts: Account[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [type, setType] = useState<TransactionType>("expense");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [counterparty, setCounterparty] = useState("");
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idempotencyKey] = useState(newIdempotencyKey);

  const showFrom = FROM_TYPES.has(type);
  const showTo = TO_TYPES.has(type);
  const from = accounts.find((a) => a.id === fromId);
  const to = accounts.find((a) => a.id === toId);
  // La moneda del movimiento es la de sus cuentas. Una transferencia entre monedas distintas no se registra.
  const currency = (showFrom ? from?.currency : undefined) ?? (showTo ? to?.currency : undefined) ?? "COP";
  const mixedCurrencies = showFrom && showTo && from && to && from.currency !== to.currency;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (mixedCurrencies) {
      setError("Las dos cuentas deben tener la misma moneda.");
      return;
    }
    setSaving(true);
    try {
      await apiRequest("/api/transactions", {
        method: "POST",
        body: {
          idempotencyKey,
          type,
          amount: normalizeDecimalInput(amount) ?? "",
          currency,
          occurredAt: new Date(`${date}T12:00:00-05:00`).toISOString(),
          description: description.trim() || null,
          category: category.trim() || null,
          counterparty: counterparty.trim() || null,
          fromAccountId: showFrom && fromId ? fromId : null,
          toAccountId: showTo && toId ? toId : null,
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Modal title="Registrar movimiento" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <label className="field">
            <span>Tipo</span>
            <select className="input" value={type} onChange={(e) => setType(e.target.value as TransactionType)}>
              {(Object.keys(TYPE_LABELS) as TransactionType[]).map((key) => (
                <option key={key} value={key}>
                  {TYPE_LABELS[key]}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Monto ({currency})</span>
            <input
              className="input"
              inputMode="decimal"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={type === "valuation_adjustment" ? "Puede ser negativo" : "0"}
            />
          </label>

          <label className="field">
            <span>Fecha</span>
            <input className="input" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </label>

          {showFrom && (
            <label className="field">
              <span>Cuenta origen</span>
              <select className="input" required value={fromId} onChange={(e) => setFromId(e.target.value)}>
                <option value="">Elige una cuenta</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency})
                  </option>
                ))}
              </select>
            </label>
          )}

          {showTo && (
            <label className="field">
              <span>{type === "valuation_adjustment" ? "Cuenta a ajustar" : "Cuenta destino"}</span>
              <select className="input" required value={toId} onChange={(e) => setToId(e.target.value)}>
                <option value="">Elige una cuenta</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency})
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="field wide">
            <span>Descripción</span>
            <input className="input" maxLength={280} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Qué fue" />
          </label>

          <label className="field">
            <span>Categoría</span>
            <input className="input" maxLength={80} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Mercado, arriendo…" />
          </label>

          <label className="field">
            <span>Contraparte</span>
            <input className="input" maxLength={160} value={counterparty} onChange={(e) => setCounterparty(e.target.value)} placeholder="Opcional" />
          </label>
        </div>

        {error && (
          <p className="error-text" role="alert" style={{ marginTop: 12 }}>
            {error}
          </p>
        )}

        <div className="form-actions">
          <span className="muted" style={{ fontSize: 13 }}>
            Monedas: las cuentas deben usar la misma moneda que el movimiento.
          </span>
          <div className="row">
            <button type="button" className="btn" onClick={onClose} disabled={saving}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "Guardando…" : "Registrar"}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
