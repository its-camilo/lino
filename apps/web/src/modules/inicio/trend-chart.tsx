import type { OverviewPoint } from "@/lib/dto";

const WIDTH = 640;
const HEIGHT = 240;
const PAD = 14;

// Gráfico de tres líneas en SVG. Las coordenadas son de dibujo; los montos de texto no pasan por aquí.
export function TrendChart({ points }: { points: OverviewPoint[] }) {
  const lines = [
    { label: "Saldo bruto", color: "var(--lino-chart-saldo)", values: points.map((p) => Number(p.grossBalance)) },
    { label: "Neto de deudas", color: "var(--lino-chart-neto-deudas)", values: points.map((p) => Number(p.netWorth)) },
    { label: "Poder de compra", color: "var(--lino-chart-poder-compra)", values: points.map((p) => Number(p.buyingPower)) },
  ];

  if (points.length < 2) {
    return (
      <p className="empty">
        Todavía no hay suficiente historial en este periodo. Cada noche, a las 23:00 (Bogotá), Lino guarda el saldo del
        día.
      </p>
    );
  }

  const all = lines.flatMap((line) => line.values);
  const rawMin = Math.min(...all);
  const rawMax = Math.max(...all);
  const min = rawMin === rawMax ? rawMin - 1 : rawMin;
  const max = rawMin === rawMax ? rawMax + 1 : rawMax;

  const x = (index: number) => PAD + (index * (WIDTH - 2 * PAD)) / (points.length - 1);
  const y = (value: number) => HEIGHT - PAD - ((value - min) / (max - min)) * (HEIGHT - 2 * PAD);
  const path = (values: number[]) =>
    values.map((value, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(value).toFixed(1)}`).join(" ");

  return (
    <figure style={{ margin: 0 }}>
      <svg className="chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Evolución de saldo, neto de deudas y poder de compra">
        {[0, 1, 2].map((step) => {
          const gy = PAD + (step * (HEIGHT - 2 * PAD)) / 2;
          return (
            <line key={step} x1={PAD} x2={WIDTH - PAD} y1={gy} y2={gy} stroke="var(--lino-border-default)" strokeWidth="1" />
          );
        })}
        {lines.map((line) => (
          <path
            key={line.label}
            d={path(line.values)}
            fill="none"
            stroke={line.color}
            strokeWidth="2.5"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <figcaption className="legend">
        {lines.map((line) => (
          <span key={line.label} style={{ ["--swatch" as string]: line.color }}>
            {line.label}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
