"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { RENTA_DISCLAIMER, TAX_YEARS, type RentaDraftResponse } from "@lino/contracts";
import { errorText, getRentaDraft, rentaExportUrl } from "@/lib/api-client";
import { formatNumber } from "@/lib/format";
import { TAX_CRITERION_LABELS } from "@/lib/labels";
import { Money } from "@/shell/money";
import { DraftSection } from "./draft-section";
import { ExogenaSection } from "./exogena-section";
import { PendingItemCard } from "./pending-item-card";

type TabId = "borrador" | "exogena" | "pendientes";

const TABS: { id: TabId; label: string }[] = [
  { id: "borrador", label: "Borrador 210" },
  { id: "exogena", label: "Exógena propia" },
  { id: "pendientes", label: "Pendientes" },
];

// Pantalla de Renta: obligación, borrador 210, exógena propia y pendientes del año elegido.
export function RentaView() {
  const [data, setData] = useState<RentaDraftResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>("borrador");

  const load = useCallback(async (year?: number) => {
    try {
      setData(await getRentaDraft(year));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    getRentaDraft()
      .then((response) => {
        if (!cancelled) {
          setData(response);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const year = data?.year;

  return (
    <>
      <header className="page-header renta-header">
        <h1>Declaración de renta</h1>
        <div className="renta-actions no-print">
          {year !== undefined ? (
            <div className="segmented" role="group" aria-label="Año gravable">
              {TAX_YEARS.map((option) => (
                <button key={option} type="button" aria-pressed={year === option} onClick={() => void load(option)}>
                  {option}
                </button>
              ))}
            </div>
          ) : null}
          <a className="btn btn-small" href={year === undefined ? "#" : rentaExportUrl(year)} download aria-disabled={year === undefined}>
            Exportar CSV
          </a>
          <button type="button" className="btn btn-small" onClick={() => window.print()}>
            Imprimir / PDF
          </button>
          <Link className="btn btn-small btn-primary" href="/asistente?modo=renta">
            Asistente de Renta
          </Link>
        </div>
      </header>

      <section className="card renta-disclaimer" aria-label="Aviso">
        <p>{RENTA_DISCLAIMER}</p>
      </section>

      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}

      {data === null && error === null ? <p className="muted">Cargando el borrador…</p> : null}

      {data ? (
        <>
          {data.inProgress ? (
            <p className="muted renta-note" role="status">
              Año {data.year} en curso: las cifras son provisionales y usan saldos actuales.
            </p>
          ) : null}

          <section className="card" aria-label="Obligación de declarar">
            <p className="card-title">Obligación de declarar · {data.year}</p>
            <p className="renta-verdict">
              {data.obligation.obligated
                ? "Sí debes declarar según estos topes."
                : "No superas ningún tope para declarar, con los datos de Lino."}
            </p>
            <p className="muted renta-note">
              UVT {data.year}: <Money value={data.uvtCop} currency="COP" /> · {data.resolutionRef}
            </p>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Criterio</th>
                    <th scope="col" className="num">
                      Tope (UVT)
                    </th>
                    <th scope="col" className="num">
                      Tope (COP)
                    </th>
                    <th scope="col" className="num">
                      Valor (COP)
                    </th>
                    <th scope="col" className="num">
                      Valor (UVT)
                    </th>
                    <th scope="col">Cumple</th>
                  </tr>
                </thead>
                <tbody>
                  {data.obligation.criteria.map((criterion) => (
                    <tr key={criterion.key}>
                      <td>
                        {TAX_CRITERION_LABELS[criterion.key]} {criterion.operator === ">=" ? "(desde)" : "(más de)"}
                      </td>
                      <td className="num">{formatNumber(String(criterion.thresholdUvt), 0)}</td>
                      <td className="num">
                        <Money value={criterion.thresholdCop} currency="COP" />
                      </td>
                      <td className="num">
                        <Money value={criterion.valueCop} currency="COP" />
                      </td>
                      <td className="num">{formatNumber(criterion.valueUvt, 2)}</td>
                      <td>
                        <span className={criterion.exceeded ? "badge negative" : "badge neutral"}>
                          {criterion.exceeded ? "Sí" : "No"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {data.draft.patrimonialComparison?.alert ? (
            <section className="renta-alert" role="alert" aria-label="Alerta patrimonial">
              <p className="renta-alert-title">Posible aumento patrimonial sin justificar</p>
              <p>
                El patrimonio líquido subió más que las rentas registradas. Monto sin justificar:{" "}
                <Money value={data.draft.patrimonialComparison.unexplainedCop} currency="COP" />.
              </p>
            </section>
          ) : null}

          <div className="tabs" role="tablist" aria-label="Secciones de Renta">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`tab-renta-${item.id}`}
                aria-selected={tab === item.id}
                aria-controls={`panel-renta-${item.id}`}
                className="tab"
                onClick={() => setTab(item.id)}
              >
                {item.label}
                {item.id === "pendientes" && data.pendings.items.length > 0 ? (
                  <span className="count-pill" aria-label={`${data.pendings.items.length} pendientes`}>
                    {data.pendings.items.length}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          <div role="tabpanel" id={`panel-renta-${tab}`} aria-labelledby={`tab-renta-${tab}`} className="tab-panel">
            {tab === "borrador" ? <DraftSection data={data} /> : null}
            {tab === "exogena" ? <ExogenaSection data={data} onChanged={() => void load(data.year)} /> : null}
            {tab === "pendientes" ? <PendingsTab data={data} onChanged={() => void load(data.year)} /> : null}
          </div>
        </>
      ) : null}
    </>
  );
}

function PendingsTab({ data, onChanged }: { data: RentaDraftResponse; onChanged: () => void }) {
  const items = data.pendings.items;
  return (
    <section className="card" aria-label="Pendientes de Renta">
      <p className="card-title">Pendientes de {data.year}</p>
      <p className="muted renta-note">
        Responde lo que falta para completar el borrador. Los pendientes de otros años aparecen en Perfil.
      </p>
      {items.length === 0 ? (
        <p className="empty">No tienes pendientes de Renta para {data.year}.</p>
      ) : (
        <ul className="list-rows">
          {items.map((item) => (
            <PendingItemCard key={item.id} item={item} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </section>
  );
}
