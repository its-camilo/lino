// Logo A de Lino: tres barras ascendentes en un cuadrado redondeado. Sus colores vienen de los tokens del tema.
export function LinoLogo({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-label="Lino" className="lino-logo">
      <rect x="0" y="0" width="48" height="48" rx="12" style={{ fill: "var(--lino-logo-fondo, var(--lino-accent))" }} />
      <rect x="11" y="26" width="7" height="12" rx="2.5" style={{ fill: "var(--lino-logo-barras-1, var(--lino-bg-surface-2))" }} />
      <rect x="20.5" y="19" width="7" height="19" rx="2.5" style={{ fill: "var(--lino-logo-barras-2, var(--lino-bg-surface))" }} />
      <rect x="30" y="12" width="7" height="26" rx="2.5" style={{ fill: "var(--lino-logo-barras-3, var(--lino-bg-base))" }} />
    </svg>
  );
}
