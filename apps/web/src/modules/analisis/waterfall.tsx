import type { AttributionComponent } from "@lino/contracts";
import { formatPoints } from "@/lib/format";
import { Money } from "@/shell/money";

const WIDTH = 640;
const HEIGHT = 220;
const PAD = 14;

// Cascada del saldo inicial al final. Las barras son de dibujo: los montos van en la lista de abajo, con formato.
export function Waterfall({
  startValue,
  endValue,
  components,
  currency,
}: {
  startValue: string;
  endValue: string;
  components: AttributionComponent[];
  currency: string;
}) {
  // Cada paso arranca donde terminó el anterior. Las dos barras de los extremos son los saldos.
  const steps: { label: string; from: number; to: number; kind: "total" | "up" | "down" }[] = [];
  let running = Number(startValue);
  steps.push({ label: "Inicio", from: 0, to: running, kind: "total" });
  for (const component of components) {
    const amount = Number(component.amount);
    steps.push({ label: component.label, from: running, to: running + amount, kind: amount < 0 ? "down" : "up" });
    running += amount;
  }
  steps.push({ label: "Final", from: 0, to: Number(endValue), kind: "total" });

  const levels = steps.flatMap((step) => [step.from, step.to]);
  const rawMin = Math.min(0, ...levels);
  const rawMax = Math.max(0, ...levels);
  const min = rawMin === rawMax ? rawMin - 1 : rawMin;
  const max = rawMin === rawMax ? rawMax + 1 : rawMax;

  const slot = (WIDTH - 2 * PAD) / steps.length;
  const barWidth = Math.max(4, slot * 0.6);
  const y = (value: number) => HEIGHT - PAD - ((value - min) / (max - min)) * (HEIGHT - 2 * PAD);
  const colorOf = (kind: "total" | "up" | "down") =>
    kind === "total" ? "var(--lino-accent)" : kind === "up" ? "var(--lino-status-positive)" : "var(--lino-status-negative)";

  return (
    <figure style={{ margin: 0 }}>
      <svg className="chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Cascada de la variación del saldo">
        <line x1={PAD} x2={WIDTH - PAD} y1={y(0)} y2={y(0)} style={{ stroke: "var(--lino-border-default)" }} strokeWidth="1" />
        {steps.map((step, index) => {
          const top = y(Math.max(step.from, step.to));
          const bottom = y(Math.min(step.from, step.to));
          const x = PAD + index * slot + (slot - barWidth) / 2;
          return (
            <rect
              key={`${step.label}-${index}`}
              x={x}
              y={top}
              width={barWidth}
              height={Math.max(1, bottom - top)}
              rx="2"
              style={{ fill: colorOf(step.kind) }}
            >
              <title>{step.label}</title>
            </rect>
          );
        })}
      </svg>
      <ol className="list-rows" style={{ listStyle: "none", padding: 0, margin: "8px 0 0" }}>
        {components.map((component) => (
          <li key={component.label} className="row" style={{ justifyContent: "space-between" }}>
            <span>{component.label}</span>
            <span className={Number(component.amount) < 0 ? "negative" : "positive"}>
              <Money value={component.amount} currency={currency} signed />
              {component.points !== null && ` · ${formatPoints(component.points, { signed: true })}`}
            </span>
          </li>
        ))}
      </ol>
    </figure>
  );
}
