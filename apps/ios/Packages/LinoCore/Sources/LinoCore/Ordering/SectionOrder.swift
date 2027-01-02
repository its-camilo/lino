// Orden de activos y créditos dentro de un nivel del árbol. Espejo de packages/core/src/credits.ts
// (withoutCreditNodes) y apps/web/src/modules/cuentas/section-order.ts.

/// Nodo que puede mostrarse en la vista de activos.
public protocol AssetViewNode: Sendable {
    var kind: AccountKind { get }
    var ownBalanceNative: String { get }
    var subtreeBalanceNative: String { get set }
    var children: [Self] { get set }
}

extension AccountTreeNode: AssetViewNode {}

/// Vista de activos: quita los créditos y sube sus subcuentas al lugar del crédito, para que ninguna quede oculta.
/// El subtotal de cada nodo se recalcula sin la deuda de los créditos.
/// Lanza error si algún saldo no es texto decimal válido.
public func withoutCreditNodes<Node: AssetViewNode>(_ nodes: [Node]) throws -> [Node] {
    var visible: [Node] = []
    for node in nodes {
        let children = try withoutCreditNodes(node.children)
        if node.kind.isCredit {
            visible.append(contentsOf: children)
            continue
        }
        var kept = node
        kept.children = children
        kept.subtreeBalanceNative = try DecimalText.sum(
            [node.ownBalanceNative] + children.map(\.subtreeBalanceNative)
        )
        visible.append(kept)
    }
    return visible
}

/// Sección a la que pertenece una cuenta dentro de su nivel.
public struct OrderableAccount: Equatable, Sendable {
    public let id: String
    public let parentId: String?
    public let kind: AccountKind

    public init(id: String, parentId: String?, kind: AccountKind) {
        self.id = id
        self.parentId = parentId
        self.kind = kind
    }
}

public enum MoveDirection: Sendable {
    case up
    case down

    var offset: Int {
        switch self {
        case .up: -1
        case .down: 1
        }
    }
}

/// Orden nuevo de un nivel completo. Es lo que acepta `ReorderAccountsRequest`.
public struct LevelOrderPlan: Equatable, Sendable {
    public let parentId: String?
    /// Todas las cuentas activas del nivel, en el orden nuevo.
    public let accountIds: [String]
}

/// Mueve una cuenta una posición dentro de su sección (activos o créditos), sin alterar la otra.
/// `accounts` va en el orden que entrega el servidor. Devuelve nil si no hay vecino en esa dirección.
public func planSectionMove(_ accounts: [OrderableAccount], id: String, direction: MoveDirection) -> LevelOrderPlan? {
    guard let target = accounts.first(where: { $0.id == id }) else { return nil }

    let credit = target.kind.isCredit
    let level = accounts.filter { $0.parentId == target.parentId }
    let section = level.filter { $0.kind.isCredit == credit }

    guard let index = section.firstIndex(where: { $0.id == id }) else { return nil }
    let other = index + direction.offset
    guard section.indices.contains(other) else { return nil }

    var moved = section
    moved.swapAt(index, other)

    // Las posiciones de la sección reciben la secuencia nueva; las de la otra sección no cambian.
    var sectionIterator = moved.makeIterator()
    let accountIds = level.map { account -> String in
        guard account.kind.isCredit == credit else { return account.id }
        return sectionIterator.next()?.id ?? account.id
    }
    return LevelOrderPlan(parentId: target.parentId, accountIds: accountIds)
}

public func canMoveInSection(_ accounts: [OrderableAccount], id: String, direction: MoveDirection) -> Bool {
    planSectionMove(accounts, id: id, direction: direction) != nil
}
