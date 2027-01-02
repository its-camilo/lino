"use client";

import { type FormEvent, useEffect, useState } from "react";
import { CREDIT_SCORE_DEFAULT_SOURCE, type CreditScoreDto, type CreditScoreSummaryDto, todayInBogotaIso } from "@lino/contracts";
import { createCreditScore, deleteCreditScore, errorText, getCreditScores, updateCreditScore } from "@/lib/api-client";
import { formatDateOnly } from "@/lib/format";

// Sección de puntaje crediticio. Carga sus propios datos: no depende del análisis del periodo.
// El puntaje es orientativo y lo escribe la persona a mano. Lino no lo consulta.
export function CreditScoreSection() {
  const [data, setData] = useState<CreditScoreSummaryDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getCreditScores()
      .then((response) => {
        if (cancelled) return;
        setData(response);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const reload = () => setVersion((v) => v + 1);

  return (
    <section className="card" aria-label="Puntaje crediticio">
      <p className="card-title">Puntaje crediticio · orientativo</p>
      <p className="score-disclaimer">
        Es el puntaje de Bancolombia que registras a mano. No es el puntaje de Datacrédito, y el de Bancolombia suele ser menor.
        Lino no lo consulta ni lo calcula.
      </p>

      {error && !data && <p className="error-text">{error}</p>}
      {!data && !error && <p className="muted">Cargando tu puntaje…</p>}
      {data && <CreditScoreBody data={data} onChanged={reload} />}
    </section>
  );
}

function CreditScoreBody({ data, onChanged }: { data: CreditScoreSummaryDto; onChanged: () => void }) {
  const [editing, setEditing] = useState<CreditScoreDto | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const newestFirst = [...data.entries].reverse();

  return (
    <>
      {data.current ? (
        <div className="score-current" aria-label="Puntaje actual">
          <p className="stat-label">Actual · {formatDateOnly(data.current.recordedOn)}</p>
          <p className="stat-value">
            {data.current.score} <span className="muted">· {data.current.source}</span>
          </p>
          <p className={changeClass(data.change)}>{changeText(data)}</p>
        </div>
      ) : (
        <p className="empty">Todavía no tienes registros. Agrega el puntaje que ves en Bancolombia.</p>
      )}

      {data.entries.length > 0 && (
        <div className="score-chart-box">
          <ScoreChart entries={data.entries} />
        </div>
      )}

      {actionError && (
        <p className="error-text" role="alert">
          {actionError}
        </p>
      )}

      {newestFirst.length > 0 && (
        <ul className="score-entries" aria-label="Historial del puntaje">
          {newestFirst.map((entry) =>
            confirmingId === entry.id ? (
              <li key={entry.id}>
                <span>¿Borrar el registro de {formatDateOnly(entry.recordedOn)} con puntaje {entry.score}?</span>
                <span className="score-entry-actions">
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={async () => {
                      try {
                        await deleteCreditScore(entry.id);
                        setConfirmingId(null);
                        setActionError(null);
                        onChanged();
                      } catch (err) {
                        setActionError(errorText(err));
                      }
                    }}
                  >
                    Sí, borrar
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirmingId(null)}>
                    Cancelar
                  </button>
                </span>
              </li>
            ) : (
              <li key={entry.id}>
                <span>
                  <strong>{entry.score}</strong> · {formatDateOnly(entry.recordedOn)} · {entry.source}
                </span>
                <span className="score-entry-actions">
                  <button type="button" className="btn btn-small" aria-label={`Editar registro del ${formatDateOnly(entry.recordedOn)}`} onClick={() => setEditing(entry)}>
                    Editar
                  </button>
                  <button
                    type="button"
                    className="btn btn-small"
                    aria-label={`Borrar registro del ${formatDateOnly(entry.recordedOn)}`}
                    onClick={() => setConfirmingId(entry.id)}
                  >
                    Borrar
                  </button>
                </span>
              </li>
            ),
          )}
        </ul>
      )}

      <ScoreForm
        key={editing?.id ?? "nuevo"}
        editing={editing}
        onCancel={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          setActionError(null);
          onChanged();
        }}
      />
    </>
  );
}

function changeClass(change: number | null): string {
  if (change === null || change === 0) return "muted";
  return change > 0 ? "positive" : "negative";
}

function changeText(data: CreditScoreSummaryDto): string {
  if (!data.previous || data.change === null) return "Sin registro anterior para comparar.";
  const since = `frente al registro del ${formatDateOnly(data.previous.recordedOn)}`;
  if (data.change === 0) return `Sin cambios ${since}.`;
  const points = Math.abs(data.change);
  return data.change > 0 ? `Subió ${points} ${points === 1 ? "punto" : "puntos"} ${since}.` : `Bajó ${points} ${points === 1 ? "punto" : "puntos"} ${since}.`;
}

// Gráfica pequeña del historial. El eje horizontal es el tiempo y el vertical, el puntaje.
// Con una sola entrada dibuja un punto. La lista de abajo tiene los mismos datos para lectores de pantalla.
export function ScoreChart({ entries }: { entries: CreditScoreDto[] }) {
  const WIDTH = 640;
  const HEIGHT = 160;
  const PAD = 16;

  const times = entries.map((entry) => Date.parse(entry.recordedOn));
  const scores = entries.map((entry) => entry.score);
  const tMin = Math.min(...times);
  const tMax = Math.max(...times);
  const sMin = Math.min(...scores);
  const sMax = Math.max(...scores);

  const x = (time: number) => (tMax === tMin ? WIDTH / 2 : PAD + ((time - tMin) / (tMax - tMin)) * (WIDTH - 2 * PAD));
  const y = (score: number) =>
    sMax === sMin ? HEIGHT / 2 : HEIGHT - PAD - ((score - sMin) / (sMax - sMin)) * (HEIGHT - 2 * PAD);
  const points = entries.map((entry, index) => ({ x: x(times[index]!), y: y(entry.score), key: entry.id }));
  const path = points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
  const first = entries[0]!;
  const last = entries[entries.length - 1]!;

  return (
    <figure style={{ margin: 0 }}>
      <svg className="chart" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`Historial del puntaje, de ${first.score} a ${last.score}`}>
        <line x1={PAD} x2={WIDTH - PAD} y1={HEIGHT - PAD} y2={HEIGHT - PAD} stroke="var(--lino-border-default)" strokeWidth="1" />
        {entries.length > 1 && (
          <path d={path} fill="none" stroke="var(--lino-chart-saldo)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        )}
        {points.map((point) => (
          <circle key={point.key} cx={point.x} cy={point.y} r="4" fill="var(--lino-chart-saldo)" />
        ))}
      </svg>
      <figcaption className="legend">
        {formatDateOnly(first.recordedOn)} a {formatDateOnly(last.recordedOn)}
      </figcaption>
    </figure>
  );
}

// Alta, o edición si llega `editing`. La fecha no puede ser futura (día de Bogotá).
function ScoreForm({
  editing,
  onCancel,
  onSaved,
}: {
  editing: CreditScoreDto | null;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const today = todayInBogotaIso();
  const [score, setScore] = useState(editing ? String(editing.score) : "");
  const [recordedOn, setRecordedOn] = useState(editing ? editing.recordedOn : today);
  const [source, setSource] = useState(editing ? editing.source : CREDIT_SCORE_DEFAULT_SOURCE);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = score.trim();
    if (!/^\d+$/.test(value)) return setFormError("El puntaje debe ser un número entero, sin decimales ni signo.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(recordedOn)) return setFormError("Indica la fecha del registro.");
    if (recordedOn > today) return setFormError("La fecha no puede ser futura.");
    if (source.trim() === "") return setFormError("Indica la fuente del puntaje.");

    const body = { score: Number(value), recordedOn, source: source.trim() };
    setPending(true);
    setFormError(null);
    try {
      if (editing) await updateCreditScore(editing.id, body);
      else await createCreditScore(body);
      onSaved();
    } catch (err) {
      setFormError(errorText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="score-form" onSubmit={submit} aria-label={editing ? "Editar registro" : "Registrar puntaje"}>
      <label className="field">
        <span>Puntaje</span>
        <input className="input" inputMode="numeric" value={score} onChange={(event) => setScore(event.target.value)} required />
      </label>
      <label className="field">
        <span>Fecha</span>
        <input className="input" type="date" max={today} value={recordedOn} onChange={(event) => setRecordedOn(event.target.value)} required />
      </label>
      <label className="field">
        <span>Fuente</span>
        <input className="input" value={source} maxLength={80} onChange={(event) => setSource(event.target.value)} required />
      </label>
      {formError && (
        <p className="error-text" role="alert">
          {formError}
        </p>
      )}
      <div className="form-actions">
        {editing ? (
          <button type="button" className="btn" onClick={onCancel}>
            Cancelar
          </button>
        ) : (
          <span />
        )}
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {editing ? "Guardar cambios" : "Agregar registro"}
        </button>
      </div>
    </form>
  );
}
