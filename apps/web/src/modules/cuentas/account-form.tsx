"use client";

import { type FormEvent, useState } from "react";
import type { Account, AccountKind } from "@lino/contracts";
import { apiRequest, errorText, newIdempotencyKey } from "@/lib/api-client";
import { fractionToPercentInput, normalizeDecimalInput, percentToFraction, trimDecimal } from "@/lib/format";
import { CDT_STATUS_LABELS, KIND_LABELS } from "@/lib/labels";
import { Modal } from "@/shell/modal";

const KINDS = Object.keys(KIND_LABELS) as AccountKind[];
const LIABILITY_KINDS: ReadonlySet<AccountKind> = new Set<AccountKind>(["credit_card", "loan"]);

interface FormState {
  name: string;
  kind: AccountKind;
  parentId: string;
  institution: string;
  currency: "COP" | "USD";
  balance: string;
  // Tasa E.A. de la cajita, en porcentaje escrito por el usuario. Vacío: sin rendimiento.
  annualRate: string;
  debt: string;
  creditLimit: string;
  cardType: string;
  billingDay: string;
  dueDay: string;
  principal: string;
  rate: string;
  termDays: string;
  startDate: string;
  maturityDate: string;
  withholding: string;
  cdtStatus: "active" | "matured" | "cancelled";
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function initialState(editing: Account | null, nativeCurrency: string): FormState {
  const cdt = editing?.cdt ?? null;
  return {
    name: editing?.name ?? "",
    kind: editing?.kind ?? "bank",
    parentId: editing?.parentId ?? "",
    institution: editing?.institution ?? "",
    currency: (editing?.currency ?? (nativeCurrency === "USD" ? "USD" : "COP")) as "COP" | "USD",
    balance: trimDecimal(editing?.ownBalance ?? "0"),
    annualRate: editing?.annualRateEa ? fractionToPercentInput(editing.annualRateEa) : "",
    debt: trimDecimal(editing?.currentDebt ?? "0"),
    creditLimit: editing?.creditLimit ? trimDecimal(editing.creditLimit) : "",
    cardType: editing?.cardType ?? "",
    billingDay: editing?.billingDay?.toString() ?? "",
    dueDay: editing?.dueDay?.toString() ?? "",
    principal: cdt ? trimDecimal(cdt.principal) : "",
    rate: cdt ? fractionToPercentInput(cdt.annualRateEa) : "",
    termDays: cdt ? cdt.termDays.toString() : "",
    startDate: cdt?.startDate ?? today(),
    maturityDate: cdt?.maturityDate ?? "",
    withholding: cdt ? fractionToPercentInput(cdt.withholdingTaxRate) : "4",
    cdtStatus: cdt?.status ?? "active",
  };
}

// Cuentas que no pueden ser padre de la cuenta editada: ella misma y sus descendientes.
function descendantIds(accounts: Account[], id: string): Set<string> {
  const result = new Set<string>();
  const pending = [id];
  let current = pending.pop();
  while (current !== undefined) {
    for (const account of accounts) {
      if (account.parentId === current && !result.has(account.id)) {
        result.add(account.id);
        pending.push(account.id);
      }
    }
    current = pending.pop();
  }
  return result;
}

function toDay(text: string): number | null {
  const trimmed = text.trim();
  return trimmed === "" ? null : Number(trimmed);
}

// Solo envía los campos que aplican al tipo. El servidor valida el resto.
// Al editar, saldo y tasa viajan solo si el usuario los cambió: así guardar el nombre no fija el saldo
// ni reinicia el rendimiento de la cuenta.
function buildBody(form: FormState, editing: Account | null): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: form.name.trim(),
    kind: form.kind,
    parentId: form.parentId || null,
    institution: form.institution.trim() || null,
  };
  if (!editing) body.currency = form.currency;

  if (form.kind === "cdt") {
    body.cdt = {
      principal: normalizeDecimalInput(form.principal) ?? "",
      annualRateEa: percentToFraction(form.rate),
      termDays: Number(form.termDays),
      startDate: form.startDate,
      maturityDate: form.maturityDate,
      withholdingTaxRate: percentToFraction(form.withholding || "4"),
      status: form.cdtStatus,
    };
  } else if (LIABILITY_KINDS.has(form.kind)) {
    body.currentDebt = normalizeDecimalInput(form.debt) ?? "0";
  } else {
    const balance = normalizeDecimalInput(form.balance) ?? "0";
    if (!editing || balance !== trimDecimal(editing.ownBalance)) body.ownBalance = balance;
  }

  if (form.kind === "cajita") {
    const rate = form.annualRate.trim();
    if (!editing) {
      if (rate !== "") body.annualRateEa = percentToFraction(rate);
    } else {
      const original = editing.annualRateEa ? fractionToPercentInput(editing.annualRateEa) : "";
      if (rate !== original) body.annualRateEa = rate === "" ? null : percentToFraction(rate);
    }
  }

  if (form.kind === "credit_card") {
    body.creditLimit = normalizeDecimalInput(form.creditLimit);
    body.cardType = form.cardType.trim() || null;
    body.billingDay = toDay(form.billingDay);
    body.dueDay = toDay(form.dueDay);
  }
  return body;
}

export function AccountForm({
  accounts,
  nativeCurrency,
  editing,
  onClose,
  onSaved,
}: {
  accounts: Account[];
  nativeCurrency: string;
  editing: Account | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(() => initialState(editing, nativeCurrency));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Una clave por formulario: si la red falla y se reintenta, no se duplica la cuenta.
  const [idempotencyKey] = useState(newIdempotencyKey);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((prev) => ({ ...prev, [key]: value }));

  const excluded = editing ? descendantIds(accounts, editing.id) : new Set<string>();
  const parentOptions = accounts.filter((a) => a.id !== editing?.id && !excluded.has(a.id));
  const isLiability = LIABILITY_KINDS.has(form.kind);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const body = { ...buildBody(form, editing), idempotencyKey };
      if (editing) {
        await apiRequest(`/api/accounts/${editing.id}`, { method: "PATCH", body });
      } else {
        await apiRequest("/api/accounts", { method: "POST", body });
      }
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  const archive = async () => {
    if (!editing) return;
    if (!window.confirm("¿Archivar esta cuenta? Deja de contar en los totales.")) return;
    setSaving(true);
    setError(null);
    try {
      await apiRequest(`/api/accounts/${editing.id}`, { method: "DELETE", body: { idempotencyKey } });
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  return (
    <Modal title={editing ? "Editar cuenta" : "Nueva cuenta"} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="form-grid">
          <label className="field">
            <span>Nombre</span>
            <input className="input" required maxLength={120} value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="Nu, Cajita Viaje…" />
          </label>

          <label className="field">
            <span>Tipo</span>
            <select className="input" value={form.kind} disabled={editing !== null} onChange={(e) => set("kind", e.target.value as AccountKind)}>
              {KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {KIND_LABELS[kind]}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Cuenta padre</span>
            <select className="input" value={form.parentId} onChange={(e) => set("parentId", e.target.value)}>
              <option value="">Sin padre (raíz)</option>
              {parentOptions.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Institución</span>
            <input className="input" maxLength={120} value={form.institution} onChange={(e) => set("institution", e.target.value)} placeholder="Opcional" />
          </label>

          <label className="field">
            <span>Moneda</span>
            <select className="input" value={form.currency} disabled={editing !== null} onChange={(e) => set("currency", e.target.value as "COP" | "USD")}>
              <option value="COP">COP</option>
              <option value="USD">USD</option>
            </select>
          </label>

          {form.kind !== "cdt" && !isLiability && (
            <label className="field">
              <span>Saldo actual</span>
              <input className="input" inputMode="decimal" value={form.balance} onChange={(e) => set("balance", e.target.value)} placeholder="0" />
            </label>
          )}

          {form.kind === "cajita" && (
            <label className="field">
              <span>Tasa E.A. (%) · opcional</span>
              <input
                className="input"
                inputMode="decimal"
                value={form.annualRate}
                onChange={(e) => set("annualRate", e.target.value)}
                placeholder="9,4"
                title="Rinde cada noche sobre el saldo propio de la cajita. Sin tasa, no rinde."
              />
            </label>
          )}

          {isLiability && (
            <label className="field">
              <span>Deuda actual</span>
              <input className="input" inputMode="decimal" value={form.debt} onChange={(e) => set("debt", e.target.value)} placeholder="0" />
            </label>
          )}

          {form.kind === "credit_card" && (
            <>
              <label className="field">
                <span>Cupo total</span>
                <input className="input" inputMode="decimal" value={form.creditLimit} onChange={(e) => set("creditLimit", e.target.value)} placeholder="0" />
              </label>
              <label className="field">
                <span>Tipo de tarjeta</span>
                <input className="input" maxLength={120} value={form.cardType} onChange={(e) => set("cardType", e.target.value)} placeholder="Mastercard Gold" />
              </label>
              <label className="field">
                <span>Día de corte</span>
                <input className="input" type="number" min={1} max={31} value={form.billingDay} onChange={(e) => set("billingDay", e.target.value)} />
              </label>
              <label className="field">
                <span>Día límite de pago</span>
                <input className="input" type="number" min={1} max={31} value={form.dueDay} onChange={(e) => set("dueDay", e.target.value)} />
              </label>
            </>
          )}

          {form.kind === "cdt" && (
            <>
              <label className="field">
                <span>Capital</span>
                <input className="input" inputMode="decimal" value={form.principal} onChange={(e) => set("principal", e.target.value)} />
              </label>
              <label className="field">
                <span>Tasa E.A. (%)</span>
                <input className="input" inputMode="decimal" value={form.rate} onChange={(e) => set("rate", e.target.value)} placeholder="10,5" />
              </label>
              <label className="field">
                <span>Plazo (días)</span>
                <input className="input" type="number" min={1} value={form.termDays} onChange={(e) => set("termDays", e.target.value)} />
              </label>
              <label className="field">
                <span>Retención (%)</span>
                <input className="input" inputMode="decimal" value={form.withholding} onChange={(e) => set("withholding", e.target.value)} />
              </label>
              <label className="field">
                <span>Fecha de inicio</span>
                <input className="input" type="date" required value={form.startDate} onChange={(e) => set("startDate", e.target.value)} />
              </label>
              <label className="field">
                <span>Fecha de vencimiento</span>
                <input className="input" type="date" required value={form.maturityDate} onChange={(e) => set("maturityDate", e.target.value)} />
              </label>
              <label className="field">
                <span>Estado</span>
                <select className="input" value={form.cdtStatus} onChange={(e) => set("cdtStatus", e.target.value as FormState["cdtStatus"])}>
                  {(Object.keys(CDT_STATUS_LABELS) as FormState["cdtStatus"][]).map((status) => (
                    <option key={status} value={status}>
                      {CDT_STATUS_LABELS[status]}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>

        {error && (
          <p className="error-text" role="alert" style={{ marginTop: 12 }}>
            {error}
          </p>
        )}

        <div className="form-actions">
          {editing ? (
            <button type="button" className="btn btn-danger" onClick={archive} disabled={saving}>
              Archivar
            </button>
          ) : (
            <span />
          )}
          <div className="row">
            <button type="button" className="btn" onClick={onClose} disabled={saving}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "Guardando…" : "Guardar"}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
