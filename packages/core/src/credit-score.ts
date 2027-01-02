// Resumen del puntaje crediticio registrado a mano. Es orientativo: Lino no lo consulta en ningún servicio.

export interface CreditScoreLike {
  id: string;
  score: number;
  // Día civil de Bogotá (YYYY-MM-DD).
  recordedOn: string;
  // Instante de creación, ISO. Desempata dos registros del mismo día.
  createdAt: string;
}

export interface CreditScoreSummary<T extends CreditScoreLike> {
  // Registro más reciente: el de fecha más tardía y, con la misma fecha, el creado después.
  current: T | null;
  previous: T | null;
  // Puntaje actual menos el anterior. Null si no hay dos registros.
  change: number | null;
}

// Orden cronológico: fecha, luego creación, luego id. Es el orden de la gráfica y del historial.
// Comparación de texto directa: las fechas ISO y los ids se ordenan igual en cualquier idioma del sistema.
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function orderCreditScoreEntries<T extends CreditScoreLike>(entries: readonly T[]): T[] {
  return [...entries].sort(
    (a, b) =>
      compareText(a.recordedOn, b.recordedOn) ||
      Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
      compareText(a.id, b.id),
  );
}

export function summarizeCreditScores<T extends CreditScoreLike>(entries: readonly T[]): CreditScoreSummary<T> {
  const newestFirst = orderCreditScoreEntries(entries).reverse();
  const [current = null, previous = null] = newestFirst;
  return {
    current,
    previous,
    change: current && previous ? current.score - previous.score : null,
  };
}
