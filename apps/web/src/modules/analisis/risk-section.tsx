"use client";

import { type ReactNode, useState } from "react";
import type { Indicator, RiskFreeRateDto, RiskIndicatorsDto, RiskSectionDto } from "@lino/contracts";
import { formatDateOnly, formatNumber, formatPercent } from "@/lib/format";

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function riskFreeLine(rf: RiskFreeRateDto): string {
  if (rf.origin === "none" || rf.annualPct === null) return rf.reason ?? "Sin tasa libre de riesgo.";
  const rate = `${formatNumber(rf.annualPct, 4)} % E.A.`;
  if (rf.origin === "manual") return `Tasa libre de riesgo: ${rate}, valor manual de Perfil → Ajustes.`;
  const asOf = rf.asOf ? `, corte del ${formatDateOnly(rf.asOf)}` : "";
  return `Tasa libre de riesgo: ${rate}. Fuente: ${rf.source ?? "Superintendencia Financiera"}${asOf}.`;
}

// Tarjeta de un indicador. Con valor muestra el número; sin datos, los días que faltan; sin aplicar, la razón.
function IndicatorCard<T>({
  label,
  help,
  indicator,
  render,
}: {
  label: string;
  help: string;
  indicator: Indicator<T>;
  render: (value: T) => { value: string; detail?: ReactNode };
}) {
  let body: ReactNode;
  if (indicator.status === "ok") {
    const shown = render(indicator.value);
    body = (
      <>
        <p className="stat-value">{shown.value}</p>
        {shown.detail && <p className="muted" style={{ fontSize: 13 }}>{shown.detail}</p>}
      </>
    );
  } else if (indicator.status === "insufficient") {
    body = (
      <p className="muted" style={{ fontSize: 14, marginTop: 4 }}>
        Datos insuficientes · necesita {indicator.required} {plural(indicator.required, "día", "días")} (hay{" "}
        {indicator.available})
      </p>
    );
  } else {
    body = (
      <>
        <p className="stat-value">No aplica</p>
        <p className="muted" style={{ fontSize: 13 }}>{indicator.reason}</p>
      </>
    );
  }

  return (
    <div className="card">
      <p className="stat-label">{label}</p>
      {body}
      <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>
        {help}
      </p>
    </div>
  );
}

function IndicatorCards({ indicators }: { indicators: RiskIndicatorsDto }) {
  return (
    <div className="grid-cards">
      <IndicatorCard
        label="Rendimiento del periodo"
        help="TWR: crecimiento sin contar aportes ni retiros."
        indicator={indicators.twr}
        render={(value) => ({ value: formatPercent(value, { signed: true }) })}
      />
      <IndicatorCard
        label="CAGR"
        help="Crecimiento anual equivalente del periodo. Cuenta desde el primer saldo positivo y necesita 30 días."
        indicator={indicators.cagr}
        render={(value) => ({ value: formatPercent(value, { signed: true }), detail: "Anualizado." })}
      />
      <IndicatorCard
        label="Volatilidad anualizada"
        help="Qué tanto oscilan los rendimientos diarios. Más alto, más movido."
        indicator={indicators.volatility}
        render={(value) => ({ value: formatPercent(value) })}
      />
      <IndicatorCard
        label="Sharpe"
        help="Rendimiento por encima de la tasa libre de riesgo, por unidad de volatilidad. Más alto, mejor."
        indicator={indicators.sharpe}
        render={(value) => ({ value: formatNumber(value, 2) })}
      />
      <IndicatorCard
        label="Sortino"
        help="Como Sharpe, pero solo castiga los días que quedan por debajo de la tasa libre de riesgo."
        indicator={indicators.sortino}
        render={(value) => ({ value: formatNumber(value, 2) })}
      />
      <IndicatorCard
        label="Máximo drawdown"
        help="La mayor caída desde un máximo anterior y el tiempo que tardó en recuperarse."
        indicator={indicators.maxDrawdown}
        render={(value) => ({
          value: formatPercent(value.pct),
          detail:
            value.peakDate === null ? (
              "Sin caídas en el periodo."
            ) : (
              <>
                Desde el {formatDateOnly(value.peakDate)}:{" "}
                {value.ongoing
                  ? "sigue en curso"
                  : `recuperado el ${formatDateOnly(value.recoveryDate ?? value.peakDate)}`}
                . Duración: {value.durationDays} {plural(value.durationDays, "día", "días")}. Hoy: {formatPercent(value.currentPct)}.
              </>
            ),
        })}
      />
      <IndicatorCard
        label="Calmar"
        help="CAGR dividido por la mayor caída. Mide cuánto crece frente al peor tramo."
        indicator={indicators.calmar}
        render={(value) => ({ value: formatNumber(value, 2) })}
      />
      <IndicatorCard
        label="Mejor día"
        help="El día con el mayor rendimiento. Los días con huecos de snapshots no cuentan."
        indicator={indicators.bestDay}
        render={(value) => ({ value: formatPercent(value.pct, { signed: true }), detail: formatDateOnly(value.date) })}
      />
      <IndicatorCard
        label="Peor día"
        help="El día con la mayor caída. Los días con huecos de snapshots no cuentan."
        indicator={indicators.worstDay}
        render={(value) => ({ value: formatPercent(value.pct, { signed: true }), detail: formatDateOnly(value.date) })}
      />
      <IndicatorCard
        label="Días positivos"
        help="Porcentaje de días con rendimiento mayor que cero."
        indicator={indicators.positiveDays}
        render={(value) => ({ value: formatPercent(value) })}
      />
    </div>
  );
}

export function RiskSection({ risk }: { risk: RiskSectionDto }) {
  const [scope, setScope] = useState<string>("total");
  const selected = risk.accounts.find((account) => account.id === scope);
  const indicators = selected ? selected.indicators : risk.total;

  return (
    <section className="card" aria-label="Riesgo y rendimiento">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
        <div style={{ flex: "1 1 240px" }}>
          <p className="card-title">Riesgo y rendimiento</p>
          <p className="muted" style={{ fontSize: 13 }}>
            {riskFreeLine(risk.riskFree)}
            {risk.riskFree.origin === "none" ? " Sharpe y Sortino no aplican hasta configurarla." : ""}
          </p>
        </div>
        <label className="field" style={{ flex: "0 1 260px" }}>
          <span>Ver</span>
          <select className="input" value={selected ? selected.id : "total"} onChange={(event) => setScope(event.target.value)}>
            <option value="total">Patrimonio total</option>
            {risk.accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div style={{ marginTop: 12 }}>
        <IndicatorCards indicators={indicators} />
      </div>

      <p className="muted" style={{ fontSize: 13, marginTop: 12 }}>
        Los aportes y retiros no cuentan como rendimiento.
        {indicators.skippedDays > 0
          ? ` ${indicators.skippedDays} ${plural(indicators.skippedDays, "día", "días")} sin capital al inicio no cuentan.`
          : ""}
      </p>
    </section>
  );
}
