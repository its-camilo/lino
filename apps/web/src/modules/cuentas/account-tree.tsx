import type { AccountTreeNodeDto } from "@/lib/dto";
import { fractionToPercentInput } from "@/lib/format";
import { KIND_LABELS } from "@/lib/labels";
import { Money } from "@/shell/money";

// Controles del modo de orden de la sección de activos. La sección decide si una fila puede moverse.
export interface AccountOrderControls {
  pending: boolean;
  canMove: (id: string, direction: -1 | 1) => boolean;
  onMove: (id: string, direction: -1 | 1) => void;
}

// Id del botón Subir o Bajar de una cuenta. Sirve para devolver el foco tras reordenar.
export function moveButtonId(id: string, direction: -1 | 1): string {
  return `cuenta-${direction < 0 ? "subir" : "bajar"}-${id}`;
}

// Árbol de cuentas de activos. El total de cada fila es el subárbol en moneda nativa, sin doble conteo.
// En modo orden, cada fila lleva Subir y Bajar. Son hermanos del botón de la fila, no hijos,
// porque un botón no puede contener a otro.
export function AccountTree({
  nodes,
  nativeCurrency,
  depth = 0,
  onSelect,
  order,
}: {
  nodes: AccountTreeNodeDto[];
  nativeCurrency: string;
  depth?: number;
  onSelect: (id: string) => void;
  order?: AccountOrderControls;
}) {
  return (
    <ul className="tree">
      {nodes.map((node) => {
        const ownLabel = node.isLiability ? "Deuda" : "Propio";
        const ownValue = node.isLiability ? (node.currentDebt ?? "0") : node.ownBalance;
        const row = (
          <button type="button" className="tree-row" style={{ paddingLeft: 12 + depth * 22 }} onClick={() => onSelect(node.id)}>
            <span>
              <span className="tree-name">{node.name}</span>
              <span className="tree-kind">
                {" · "}
                {KIND_LABELS[node.kind]}
                {node.institution ? ` · ${node.institution}` : ""}
                {node.annualRateEa ? ` · ${fractionToPercentInput(node.annualRateEa)} % E.A.` : ""}
              </span>
            </span>
            <span className="tree-values">
              <Money value={node.subtreeBalanceNative} currency={nativeCurrency} />
              <small>
                {ownLabel}: <Money value={ownValue} currency={node.currency} />
              </small>
            </span>
          </button>
        );

        return (
          <li key={node.id}>
            {order ? (
              <div className="tree-item">
                {row}
                <div className="tree-move">
                  <button
                    id={moveButtonId(node.id, -1)}
                    type="button"
                    className="btn btn-small"
                    aria-label={`Subir ${node.name}`}
                    disabled={order.pending || !order.canMove(node.id, -1)}
                    onClick={() => order.onMove(node.id, -1)}
                  >
                    Subir
                  </button>
                  <button
                    id={moveButtonId(node.id, 1)}
                    type="button"
                    className="btn btn-small"
                    aria-label={`Bajar ${node.name}`}
                    disabled={order.pending || !order.canMove(node.id, 1)}
                    onClick={() => order.onMove(node.id, 1)}
                  >
                    Bajar
                  </button>
                </div>
              </div>
            ) : (
              row
            )}
            {node.children.length > 0 && (
              <AccountTree nodes={node.children} nativeCurrency={nativeCurrency} depth={depth + 1} onSelect={onSelect} order={order} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
