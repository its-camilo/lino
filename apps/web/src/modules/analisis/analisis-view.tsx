"use client";

import { useEffect, useMemo, useState } from "react";
import type { AnalysisResponse, PeriodKey } from "@lino/contracts";
import { apiRequest, errorText } from "@/lib/api-client";
import { formatDateOnly, formatPercent } from "@/lib/format";
import { TrendChart } from "@/modules/inicio/trend-chart";
import { Money } from "@/shell/money";
import { useSettings } from "@/shell/settings-context";
import { AttributionTree } from "./attribution-tree";
import { Waterfall } from "./waterfall";

const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: "1S", label: "1S" },
  { key: "1M", label: "1M" },
  { key: "MTD", label: "MTD" },
  { key: "1A", label: "1A" },
  { key: "YTD", label: "YTD" },
  { key: "custom", label: "Personalizado" },
];

const FORECAST_LABEL: Record<string, string> = { positiva: "Positiva", estable: "Estable", negativa: "Negativa" };

export function AnalisisView() {
  const { settings } = useSettings();
  const [period, setPeriod] = useState<PeriodKey>("1M");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [data, setData] = useState<AnalysisResponse | null>(null);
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
    apiRequest<AnalysisResponse>(`/api/analysis?${query}`)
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

  const selector = (
    <div className="row" style={{ justifyContent: "space-between" }}>
      <div className="segmented" role="group" aria-label="Periodo">
        {PERIODS.map((item) => (
          <button key={item.key} type="button" aria-pressed={period === item.key} onClick={() => setPeriod(item.key)}>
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
  );

  if (!data) {
    return (
      <>
        {selector}
        <div className="card">
          {error ? <p className="error-text">{error}</p> : <p className="muted">Calculando la variación…</p>}
        </div>
      </>
    );
  }

  const cur = data.nativeCurrency;

  return (
    <>
      {selector}
      {error && <p className="error-text">{error}</p>}

      {data.status !== "ready" || data.change === null || data.startValue === null || data.endValue === null ? (
        <section className="card" aria-label="Sin análisis">
          <p className="empty">{data.message}</p>
        </section>
      ) : (
        <AnalysisReady data={data} cur={cur} hidden={settings.hideBalances} change={data.change} startValue={data.startValue} endValue={data.endValue} />
      )}

      {data.series.length > 0 && (
        <section className="card" aria-label="Evolución">
          <p className="card-title">
            Evolución · {formatDateOnly(data.period.start)} a {formatDateOnly(data.period.end)}
          </p>
          <TrendChart points={data.series} />
        </section>
      )}
    </>
  );
}

function AnalysisReady({
  data,
  cur,
  hidden,
  change,
  startValue,
  endValue,
}: {
  data: AnalysisResponse;
  cur: string;
  hidden: boolean;
  change: string;
  startValue: string;
  endValue: string;
}) {
  const { metrics, forecast, attribution, components, changePct } = data;
  const positive = Number(change) >= 0;

  return (
    <>
      <section className="hero" aria-label="Variación del periodo">
        <p className="muted">
          Punto de partida {data.period.baseDate ? formatDateOnly(data.period.baseDate) : "—"}
          {data.period.live ? " · hoy en vivo" : ` · hasta ${data.period.endDate ? formatDateOnly(data.period.endDate) : "—"}`}
        </p>
        <p className="hero-amount">
          <Money value={endValue} currency={cur} />
        </p>
        <div className="row">
          <span className={`badge ${positive ? "positive" : "negative"}`}>
            <Money value={change} currency={cur} signed />
            {" · "}
            {formatPercent(changePct, { signed: true })}
          </span>
        </div>
        <p style={{ marginTop: 12 }}>
          {hidden ? "Saldos ocultos. Muestra los saldos para ver la explicación de la variación." : data.text}
        </p>
      </section>

      <section className="card" aria-label="Cascada">
        <p className="card-title">Cascada del periodo</p>
        <Waterfall startValue={startValue} endValue={endValue} components={components} currency={cur} />
      </section>

      {attribution && (
        <section className="card" aria-label="Atribución por nodo">
          <p className="card-title">Aportes por cuenta</p>
          <p className="muted" style={{ fontSize: 13, marginBottom: 8 }}>
            Cada fila es lo que aportó esa cuenta por rendimiento y transferencias. Las subcuentas van debajo y no se
            suman dos veces.
          </p>
          <AttributionTree nodes={attribution.nodes} nativeCurrency={cur} />
          <ul className="tree" style={{ marginTop: 12, borderTop: "1px solid var(--lino-border-default)" }}>
            <SummaryLine label="Efecto cambiario" value={attribution.fxEffect} cur={cur} />
            <SummaryLine label="Aportes y retiros externos" value={attribution.externalFlow} cur={cur} />
            <SummaryLine label="Residuo (redondeos y diferencias de valoración)" value={attribution.residual} cur={cur} />
          </ul>
        </section>
      )}

      {metrics && (
        <section className="grid-cards" aria-label="Métricas">
          <div className="card">
            <p className="stat-label">Crecimiento del periodo</p>
            <p className="stat-value">{formatPercent(metrics.twrPct, { signed: true })}</p>
            <p className="muted" style={{ fontSize: 13 }}>
              TWR: retorno sin contar aportes ni retiros.
            </p>
          </div>
          <div className="card">
            <p className="stat-label">Drawdown máximo</p>
            <p className="stat-value">{formatPercent(metrics.maxDrawdownPct)}</p>
          </div>
          <div className="card">
            <p className="stat-label">Drawdown actual</p>
            <p className="stat-value">{formatPercent(metrics.currentDrawdownPct)}</p>
          </div>
          <div className="card">
            <p className="stat-label">CAGR</p>
            <p className="stat-value">{metrics.cagrPct !== null ? formatPercent(metrics.cagrPct, { signed: true }) : "—"}</p>
            <p className="muted" style={{ fontSize: 13 }}>
              {metrics.cagrPct !== null ? "Anualizado." : "Hacen falta 30 días de historial."}
            </p>
          </div>
          <div className="card">
            <p className="stat-label">Proyección a 1 año</p>
            <p className="stat-value">
              <Money value={metrics.projection.projectedNetWorth} currency={cur} />
            </p>
            <p className="muted" style={{ fontSize: 13 }}>
              {metrics.projection.basis === "cagr"
                ? `Con el CAGR de ${formatPercent(metrics.projection.ratePct)}.`
                : `Con el TWR del periodo (${formatPercent(metrics.projection.ratePct)}), sin anualizar.`}
              {metrics.projection.yieldGain !== null &&
                " El resto del patrimonio usa esa tasa; cajitas y CDT crecen con sus tasas propias."}
            </p>
          </div>
          <div className="card">
            <p className="stat-label">Previsión</p>
            <p className="stat-value">{forecast ? FORECAST_LABEL[forecast.trend] ?? forecast.trend : "—"}</p>
            <p className="muted" style={{ fontSize: 13 }}>
              {forecast?.yieldGrowth
                ? "Resto del patrimonio más el rendimiento de cajitas y CDT."
                : "Tendencia de 30 días del saldo neto."}
              {forecast?.monthlyChangePct ? ` Cambio mensual estimado: ${formatPercent(forecast.monthlyChangePct)}.` : ""}
            </p>
          </div>
        </section>
      )}

      {metrics && metrics.skippedDays > 0 && (
        <p className="muted" style={{ fontSize: 13 }}>
          {metrics.skippedDays} {metrics.skippedDays === 1 ? "día" : "días"} sin retorno definido (saldo cero o negativo) se
          tomaron como cero.
        </p>
      )}
    </>
  );
}

function SummaryLine({ label, value, cur }: { label: string; value: string; cur: string }) {
  return (
    <li>
      <div className="tree-row">
        <span className="tree-name">{label}</span>
        <span className="tree-values">
          <Money value={value} currency={cur} signed />
        </span>
      </div>
    </li>
  );
}
