import type { AccountTreeNodeDto } from "@/lib/dto";
import { fractionToPercentInput } from "@/lib/format";
import { KIND_LABELS } from "@/lib/labels";
import { Money } from "@/shell/money";

// Árbol de cuentas. El total de cada fila es el subárbol en moneda nativa, sin doble conteo.
export function AccountTree({
  nodes,
  nativeCurrency,
  depth = 0,
  onSelect,
}: {
  nodes: AccountTreeNodeDto[];
  nativeCurrency: string;
  depth?: number;
  onSelect: (id: string) => void;
}) {
  return (
    <ul className="tree">
      {nodes.map((node) => {
        const ownLabel = node.isLiability ? "Deuda" : "Propio";
        const ownValue = node.isLiability ? (node.currentDebt ?? "0") : node.ownBalance;
        return (
          <li key={node.id}>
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
            {node.children.length > 0 && (
              <AccountTree nodes={node.children} nativeCurrency={nativeCurrency} depth={depth + 1} onSelect={onSelect} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
