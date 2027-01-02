import type { Account } from "@lino/contracts";
import type { CreditProductDto, CreditsSectionDto } from "@/lib/dto";
import { Money } from "@/shell/money";
import { type AccountOrderControls, moveButtonId } from "./account-tree";

// Sección Créditos: tarjetas y préstamos, fuera del árbol de activos. Los totales van en moneda nativa.
// Cada producto se muestra en su moneda. Un valor que no aplica (cupo de un préstamo) muestra "—".
export function CreditsSection({
  credits,
  accounts,
  nativeCurrency,
  onSelect,
  order,
}: {
  credits: CreditsSectionDto;
  accounts: Account[];
  nativeCurrency: string;
  onSelect: (id: string) => void;
  order?: AccountOrderControls;
}) {
  const { products, totals } = credits;
  const hasForeign = products.some((product) => product.currency !== nativeCurrency);
  const nameOf = (id: string | null) => (id ? accounts.find((account) => account.id === id)?.name ?? null : null);

  return (
    <>
      <div className="grid-cards" aria-label="Totales de créditos">
        <div className="card">
          <p className="stat-label">Cupo total</p>
          <p className="stat-value">
            <Money value={totals.creditLimit} currency={nativeCurrency} />
          </p>
        </div>
        <div className="card">
          <p className="stat-label">Deuda actual</p>
          <p className="stat-value">
            <Money value={totals.currentDebt} currency={nativeCurrency} />
          </p>
        </div>
        <div className="card">
          <p className="stat-label">Disponible</p>
          <p className="stat-value">
            <Money value={totals.available} currency={nativeCurrency} />
          </p>
        </div>
      </div>
      <p className="muted credit-note">
        Totales en {nativeCurrency}. El disponible es el cupo menos la deuda de cada tarjeta, sin pasarse de cero.
        {hasForeign ? ` Los productos en otra moneda se convierten a ${nativeCurrency} con la tasa del día.` : ""}
      </p>

      {products.length === 0 ? (
        <p className="empty">Aún no tienes tarjetas ni créditos. Crea una cuenta de tipo tarjeta de crédito o crédito.</p>
      ) : (
        <ul className="tree">
          {products.map((product) => (
            <CreditRow key={product.id} product={product} parentName={nameOf(product.parentId)} onSelect={onSelect} order={order} />
          ))}
        </ul>
      )}
    </>
  );
}

function CreditRow({
  product,
  parentName,
  onSelect,
  order,
}: {
  product: CreditProductDto;
  parentName: string | null;
  onSelect: (id: string) => void;
  order?: AccountOrderControls;
}) {
  // Tarjetas: su tipo guardado. Préstamos: "Crédito", salvo que tengan un tipo guardado.
  const typeLabel = product.cardType ?? (product.kind === "loan" ? "Crédito" : "Tarjeta de crédito");
  const where = [product.institution ?? "Sin banco", typeLabel, parentName ? `bajo ${parentName}` : null].filter(Boolean).join(" · ");
  const row = (
    <button type="button" className="tree-row credit-row" onClick={() => onSelect(product.id)}>
      <span className="credit-main">
        <span className="tree-name">{product.name}</span>
        <span className="tree-kind">{where}</span>
      </span>
      <span className="credit-figures">
        <span>
          <small>Cupo</small>
          {product.creditLimit === null ? "—" : <Money value={product.creditLimit} currency={product.currency} />}
        </span>
        <span>
          <small>Deuda</small>
          <Money value={product.currentDebt} currency={product.currency} />
        </span>
        <span>
          <small>Disponible</small>
          {product.available === null ? "—" : <Money value={product.available} currency={product.currency} />}
        </span>
      </span>
    </button>
  );

  if (!order) return <li>{row}</li>;
  return (
    <li>
      <div className="tree-item">
        {row}
        <div className="tree-move">
          <button
            id={moveButtonId(product.id, -1)}
            type="button"
            className="btn btn-small"
            aria-label={`Subir ${product.name}`}
            disabled={order.pending || !order.canMove(product.id, -1)}
            onClick={() => order.onMove(product.id, -1)}
          >
            Subir
          </button>
          <button
            id={moveButtonId(product.id, 1)}
            type="button"
            className="btn btn-small"
            aria-label={`Bajar ${product.name}`}
            disabled={order.pending || !order.canMove(product.id, 1)}
            onClick={() => order.onMove(product.id, 1)}
          >
            Bajar
          </button>
        </div>
      </div>
    </li>
  );
}
