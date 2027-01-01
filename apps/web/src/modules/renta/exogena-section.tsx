"use client";

import { useState } from "react";
import type { RentaDraftResponse, TaxCategory, TaxMovement } from "@lino/contracts";
import { classifyTransaction, errorText } from "@/lib/api-client";
import { formatDateOnly } from "@/lib/format";
import { EXOGENA_CONCEPT_LABELS, TAX_CATEGORY_LABELS } from "@/lib/labels";
import { Money } from "@/shell/money";

const CATEGORIES = Object.keys(TAX_CATEGORY_LABELS) as TaxCategory[];
// Solo los movimientos que pueden tener categoría fiscal. Los ajustes de valoración no entran.
const CLASSIFIABLE = new Set(["income", "yield", "expense", "fee", "transfer"]);

// Exógena propia por contraparte, categoría y cuenta; patrimonio al 31-dic; y clasificación rápida.
export function ExogenaSection({ data, onChanged }: { data: RentaDraftResponse; onChanged: () => void }) {
  const [onlyUnclassified, setOnlyUnclassified] = useState(true);
  const movements = data.movements.filter((movement) => CLASSIFIABLE.has(movement.type));
  const visible = onlyUnclassified ? movements.filter((movement) => movement.taxCategory === null) : movements;

  return (
    <div className="renta-stack">
      <section className="card" aria-label="Exógena propia">
        <p className="card-title">Exógena propia</p>
        <p className="muted renta-note">Lo que registraste en Lino, agrupado para conciliarlo con tu declaración.</p>
        {data.exogena.rows.length === 0 ? (
          <p className="empty">No hay movimientos clasificables en este año.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Concepto</th>
                  <th scope="col">Contraparte</th>
                  <th scope="col">Categoría fiscal</th>
                  <th scope="col">Cuenta</th>
                  <th scope="col" className="num">
                    Movimientos
                  </th>
                  <th scope="col" className="num">
                    Monto
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.exogena.rows.map((row, index) => (
                  <tr key={`${row.concept}-${row.counterparty}-${row.accountId ?? "none"}-${index}`}>
                    <td>{EXOGENA_CONCEPT_LABELS[row.concept]}</td>
                    <td>{row.counterparty}</td>
                    <td>{row.taxCategory ? TAX_CATEGORY_LABELS[row.taxCategory] : "Sin categoría"}</td>
                    <td>{row.accountName ?? "—"}</td>
                    <td className="num">{row.count}</td>
                    <td className="num">
                      <Money value={row.amountCop} currency="COP" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-label="Saldos al 31 de diciembre">
        <p className="card-title">Saldos al 31 de diciembre</p>
        <p className="muted renta-note">
          {data.inProgress
            ? "Año en curso: saldos actuales, no el cierre del año."
            : "Saldo de cada cuenta en la foto del 31 de diciembre."}
        </p>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Cuenta</th>
                <th scope="col">Tipo</th>
                <th scope="col" className="num">
                  Saldo local
                </th>
                <th scope="col" className="num">
                  Valor COP
                </th>
                <th scope="col">Foto</th>
              </tr>
            </thead>
            <tbody>
              {data.exogena.wealth.map((line) => (
                <tr key={line.accountId}>
                  <td>{line.name}</td>
                  <td>{line.isLiability ? "Deuda" : "Activo"}</td>
                  <td className="num">
                    <Money value={line.balanceLocal} currency={line.currency} />
                  </td>
                  <td className="num">
                    {line.valueCop === null ? "Sin TRM" : <Money value={line.valueCop} currency="COP" />}
                  </td>
                  <td>{line.snapshotDate ? formatDateOnly(line.snapshotDate) : "Saldo actual"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" aria-label="Clasificar movimientos">
        <div className="row renta-classify-head">
          <p className="card-title">Clasificar movimientos</p>
          <label className="check-label">
            <input type="checkbox" checked={onlyUnclassified} onChange={(event) => setOnlyUnclassified(event.target.checked)} />
            <span>Solo sin categoría</span>
          </label>
        </div>
        {visible.length === 0 ? (
          <p className="empty">No hay movimientos por clasificar.</p>
        ) : (
          <ul className="list-rows">
            {visible.map((movement) => (
              <ClassifyRow key={movement.id} movement={movement} onDone={onChanged} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ClassifyRow({ movement, onDone }: { movement: TaxMovement; onDone: () => void }) {
  const [category, setCategory] = useState<string>(movement.taxCategory ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = movement.description ?? movement.counterparty ?? "Sin descripción";

  const save = async () => {
    if (category === "") {
      setError("Elige una categoría.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await classifyTransaction(movement.id, { taxCategory: category as TaxCategory });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li>
      <div className="list-main">
        <p className="renta-pending-question">{label}</p>
        <small>
          {formatDateOnly(movement.date)} · <Money value={movement.amount} currency={movement.currency} />
          {movement.counterparty ? ` · ${movement.counterparty}` : ""}
        </small>
        {error ? (
          <p className="error-text" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="list-side renta-classify-controls">
        <label className="field">
          <span className="visually-hidden">Categoría fiscal</span>
          <select className="input" value={category} onChange={(event) => setCategory(event.target.value)} disabled={busy}>
            <option value="">Elegir…</option>
            {CATEGORIES.map((item) => (
              <option key={item} value={item}>
                {TAX_CATEGORY_LABELS[item]}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-small btn-primary" onClick={save} disabled={busy}>
          {busy ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </li>
  );
}
