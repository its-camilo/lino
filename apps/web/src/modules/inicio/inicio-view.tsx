"use client";

import { useEffect, useMemo, useState } from "react";
import type { PeriodKey } from "@lino/contracts";
import { apiRequest, errorText } from "@/lib/api-client";
import type { OverviewResponse } from "@/lib/dto";
import { formatDateOnly, formatNumber, formatPercent } from "@/lib/format";
import { Money } from "@/shell/money";
import { useSettings } from "@/shell/settings-context";
import { TrendChart } from "./trend-chart";

const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: "1S", label: "1S" },
  { key: "1M", label: "1M" },
  { key: "MTD", label: "MTD" },
  { key: "1A", label: "1A" },
  { key: "YTD", label: "YTD" },
  { key: "custom", label: "Personalizado" },
];

const FORECAST_LABEL: Record<string, string> = {
  positiva: "Positiva",
  estable: "Estable",
  negativa: "Negativa",
};

export function InicioView() {
  const { settings } = useSettings();
  const [period, setPeriod] = useState<PeriodKey>("1M");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Null mientras el periodo personalizado no tenga las dos fechas.
  const query = useMemo(() => {
    if (period !== "custom") return `period=${period}`;
    if (!custom.from || !custom.to) return null;
    return `period=custom&from=${custom.from}&to=${custom.to}`;
  }, [period, custom]);

  useEffect(() => {
    if (query === null) return;
    let cancelled = false;
    apiRequest<OverviewResponse>(`/api/overview?${query}`)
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
  }, [query]);

  if (!data) {
    return (
      <div className="card">
        {error ? <p className="error-text">{error}</p> : <p className="muted">Cargando tu saldo…</p>}
      </div>
    );
  }

  const cur = data.nativeCurrency;
  const { variation, forecast, trm } = data;

  return (
    <>
      <section className="hero" aria-label="Saldo principal">
        <p className="muted">Saldo neto · {cur}</p>
        <p className="hero-amount">
          <Money value={data.current.netWorth} currency={cur} />
        </p>
        <div className="row">
          {variation && (
            <span className={`badge ${Number(variation.absoluteChange) < 0 ? "negative" : "positive"}`}>
              <Money value={variation.absoluteChange} currency={cur} signed />
              {" · "}
              {formatPercent(variation.percentChange, { signed: true })}
            </span>
          )}
          {forecast && (
            <span className={`badge ${forecast.trend}`} title="Previsión a 30 días de la tendencia de 30 días">
              Previsión: {FORECAST_LABEL[forecast.trend] ?? forecast.trend}
            </span>
          )}
        </div>
      </section>

      <div className="row" style={{ justifyContent: "space-between" }}>
        <div className="segmented" role="group" aria-label="Periodo">
          {PERIODS.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={period === item.key}
              onClick={() => setPeriod(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
        {period === "custom" && (
          <div className="row">
            <input
              type="date"
              className="input"
              aria-label="Desde"
              value={custom.from}
              onChange={(event) => setCustom({ ...custom, from: event.target.value })}
            />
            <input
              type="date"
              className="input"
              aria-label="Hasta"
              value={custom.to}
              onChange={(event) => setCustom({ ...custom, to: event.target.value })}
            />
          </div>
        )}
      </div>
      {error && <p className="error-text">{error}</p>}

      <section className="card" aria-label="Evolución">
        <p className="card-title">Evolución · {formatDateOnly(data.period.start)} a {formatDateOnly(data.period.end)}</p>
        <TrendChart points={data.series} />
      </section>

      <section className="grid-cards" aria-label="Resumen">
        <SummaryCard label="Saldo bruto" value={data.current.grossBalance} currency={cur} />
        <SummaryCard label="Deudas" value={data.current.totalDebt} currency={cur} />
        <SummaryCard label="Cupo disponible" value={data.current.availableCredit} currency={cur} />
        <SummaryCard label="Poder de compra" value={data.current.buyingPower} currency={cur} />
        <div className="card">
          <p className="stat-label">TRM vigente</p>
          {trm ? (
            <>
              <p className="stat-value">
                {settings.hideBalances ? "••••••" : `$ ${formatNumber(trm.rate, 2)}`}
              </p>
              <p className="muted" style={{ fontSize: 13 }}>
                COP por USD · {formatDateOnly(trm.date)}
              </p>
            </>
          ) : (
            <p className="muted" style={{ fontSize: 14, marginTop: 6 }}>
              Sin TRM todavía. Se carga cada mañana.
            </p>
          )}
        </div>
      </section>

      {variation === null && (
        <p className="muted" style={{ fontSize: 13 }}>
          No hay saldos guardados para este periodo, así que no hay variación que mostrar.
        </p>
      )}
      {forecast && (
        <p className="muted" style={{ fontSize: 13 }}>
          {forecast.yieldGrowth
            ? "Previsión: tendencia del resto del patrimonio más el rendimiento de cajitas y CDT, con un umbral de ±1 % mensual."
            : "Previsión: tendencia de los últimos 30 días del saldo neto, con un umbral de ±1 % mensual."}
          {forecast.monthlyChangePct !== null && ` Cambio mensual estimado: ${forecast.monthlyChangePct} %.`}
          {forecast.yieldGrowth && (
            <>
              {" "}
              Rendimiento de cajitas y CDT a 30 días: <Money value={forecast.yieldGrowth.gain} currency={cur} signed />.
            </>
          )}
        </p>
      )}
    </>
  );
}

function SummaryCard({ label, value, currency }: { label: string; value: string; currency: string }) {
  return (
    <div className="card">
      <p className="stat-label">{label}</p>
      <p className="stat-value">
        <Money value={value} currency={currency} />
      </p>
    </div>
  );
}
