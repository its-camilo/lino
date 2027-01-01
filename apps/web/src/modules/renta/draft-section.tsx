import type { RentaDraftResponse } from "@lino/contracts";
import { formatNumber } from "@/lib/format";
import { Money } from "@/shell/money";

const BALANCE_TEXT: Record<RentaDraftResponse["draft"]["balance"]["status"], string> = {
  a_pagar: "Saldo a pagar",
  a_favor: "Saldo a favor",
  sin_saldo: "Sin saldo",
};

// Borrador 210: saldo, casillas con fórmula y artículo, comparación patrimonial y supuestos.
export function DraftSection({ data }: { data: RentaDraftResponse }) {
  const { draft } = data;
  const comparison = draft.patrimonialComparison;
  const balance = draft.balance.amountCop.replace(/^-/, "");

  return (
    <div className="renta-stack">
      <section className="card renta-summary" aria-label="Saldo del borrador">
        <div>
          <p className="stat-label">{BALANCE_TEXT[draft.balance.status]}</p>
          <p className="stat-value">
            <Money value={balance} currency="COP" />
          </p>
        </div>
        {draft.complete ? null : (
          <p className="renta-incomplete" role="status">
            El borrador está incompleto: revisa los supuestos antes de usar estas cifras.
          </p>
        )}
      </section>

      <section className="card" aria-label="Líneas del borrador 210">
        <p className="card-title">Líneas del borrador 210</p>
        <p className="muted renta-note">
          Códigos internos del borrador. No son números de casilla oficiales del Formulario 210.
        </p>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Código</th>
                <th scope="col">Concepto</th>
                <th scope="col" className="num">
                  Monto COP
                </th>
                <th scope="col" className="num">
                  UVT
                </th>
                <th scope="col">Fórmula</th>
                <th scope="col">Artículo ET</th>
                <th scope="col" className="num">
                  Movimientos
                </th>
              </tr>
            </thead>
            <tbody>
              {draft.lines.map((line) => (
                <tr key={line.code}>
                  <td>{line.code}</td>
                  <td>{line.name}</td>
                  <td className="num">
                    <Money value={line.amountCop} currency="COP" />
                  </td>
                  <td className="num">{line.amountUvt === null ? "—" : formatNumber(line.amountUvt, 2)}</td>
                  <td>{line.formula}</td>
                  <td>{line.article}</td>
                  <td className="num">{line.sourceIds.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {comparison ? (
        <section className="card" aria-label="Comparación patrimonial">
          <p className="card-title">Comparación patrimonial (ET arts. 236 a 239)</p>
          <dl className="renta-dl">
            <div>
              <dt>Patrimonio líquido del año anterior</dt>
              <dd>
                <Money value={comparison.previousNetCop} currency="COP" />
              </dd>
            </div>
            <div>
              <dt>Patrimonio líquido del año</dt>
              <dd>
                <Money value={comparison.currentNetCop} currency="COP" />
              </dd>
            </div>
            <div>
              <dt>Aumento</dt>
              <dd>
                <Money value={comparison.deltaCop} currency="COP" />
              </dd>
            </div>
            <div>
              <dt>Rentas registradas</dt>
              <dd>
                <Money value={comparison.rentasCop} currency="COP" />
              </dd>
            </div>
            <div>
              <dt>Sin justificar</dt>
              <dd>
                <Money value={comparison.unexplainedCop} currency="COP" />
              </dd>
            </div>
          </dl>
        </section>
      ) : null}

      <section className="card" aria-label="Supuestos del borrador">
        <p className="card-title">Supuestos</p>
        <ul className="renta-list">
          {draft.assumptions.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
