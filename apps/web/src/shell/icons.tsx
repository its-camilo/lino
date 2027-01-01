// Íconos lineales de 24 px. Se dibujan con currentColor para tomar el color del tema.
const common = { width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };

export function HomeIcon() {
  return (
    <svg {...common}>
      <path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
    </svg>
  );
}

export function WalletIcon() {
  return (
    <svg {...common}>
      <rect x="3" y="6" width="18" height="14" rx="3" />
      <path d="M3 10h18M16 15h2" />
    </svg>
  );
}

export function ChartIcon() {
  return (
    <svg {...common}>
      <path d="M4 19V5M4 19h16M8 15l4-4 3 3 5-6" />
    </svg>
  );
}

export function ChatIcon() {
  return (
    <svg {...common}>
      <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V16A1.5 1.5 0 0 1 4 14.5z" />
    </svg>
  );
}

export function EyeIcon({ off }: { off: boolean }) {
  return off ? (
    <svg {...common}>
      <path d="M3 3l18 18M10.6 6.1A10 10 0 0 1 12 6c5 0 9 5 10 6-.4.6-1.2 1.6-2.4 2.7M6.6 6.7C4.2 8.2 2.6 10.3 2 12c1 1.9 4.5 6 10 6 1.7 0 3.2-.5 4.5-1.2M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </svg>
  ) : (
    <svg {...common}>
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

// Declaración de renta: hoja con líneas de cifras.
export function TaxIcon() {
  return (
    <svg {...common}>
      <path d="M6 3h9l4 4v14H6z" />
      <path d="M9 12h7M9 16h5M9 8h3" />
    </svg>
  );
}
