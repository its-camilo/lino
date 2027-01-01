import type { AttributionNodeDto } from "@lino/contracts";
import { formatPoints } from "@/lib/format";
import { Money } from "@/shell/money";

// Árbol de aportes. Cada fila es el aporte propio del nodo; los hijos van debajo y se suman aparte.
// Las filas con hijos o activos se despliegan con <details>.
export function AttributionTree({ nodes, nativeCurrency }: { nodes: AttributionNodeDto[]; nativeCurrency: string }) {
  return (
    <ul className="tree">
      {nodes.map((node) => (
        <AttributionItem key={node.id} node={node} nativeCurrency={nativeCurrency} />
      ))}
    </ul>
  );
}

function AttributionItem({ node, nativeCurrency }: { node: AttributionNodeDto; nativeCurrency: string }) {
  const hasChildren = node.children.length > 0;
  const hasDetail = hasChildren || node.assets !== null || node.assetsNote !== null;

  const label = (
    <>
      <span className="tree-name">{node.name}</span>
      {node.subtreeAmount !== node.amount && (
        <span className="tree-kind">
          {" · subárbol "}
          <Money value={node.subtreeAmount} currency={nativeCurrency} />
        </span>
      )}
    </>
  );
  const values = (
    <span className="tree-values">
      <span className={Number(node.amount) < 0 ? "negative" : "positive"}>
        <Money value={node.amount} currency={nativeCurrency} signed />
      </span>
      <small>{node.points !== null ? formatPoints(node.points, { signed: true }) : "sin saldo inicial"}</small>
    </span>
  );

  if (!hasDetail) {
    return (
      <li>
        <div className="tree-row">
          <span>{label}</span>
          {values}
        </div>
      </li>
    );
  }

  return (
    <li>
      <details>
        <summary className="tree-row">
          <span>{label}</span>
          {values}
        </summary>
        {node.assets && (
          <ul className="tree" style={{ paddingLeft: 22 }}>
            {node.assets.map((asset) => (
              <li key={asset.label}>
                <div className="tree-row">
                  <span>
                    <span className="tree-name">{asset.label}</span>
                    {asset.quantityEffect !== null && asset.priceEffect !== null && (
                      <span className="tree-kind">
                        {" · cantidad "}
                        <Money value={asset.quantityEffect} currency={nativeCurrency} signed />
                        {" · precio "}
                        <Money value={asset.priceEffect} currency={nativeCurrency} signed />
                      </span>
                    )}
                  </span>
                  <span className="tree-values">
                    <Money value={asset.amount} currency={nativeCurrency} signed />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {node.assetsNote && (
          <p className="muted" style={{ fontSize: 13, padding: "4px 12px 8px 22px" }}>
            {node.assetsNote}
          </p>
        )}
        {hasChildren && (
          <div style={{ paddingLeft: 22 }}>
            <AttributionTree nodes={node.children} nativeCurrency={nativeCurrency} />
          </div>
        )}
      </details>
    </li>
  );
}
