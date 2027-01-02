// Cuentas: árbol, créditos, movimientos y sus escrituras. Espejo de packages/contracts y apps/web/src/lib/dto.ts.

public enum AccountKind: String, Codable, Equatable, Sendable, CaseIterable {
    case cash
    case bank
    case virtual
    case cajita
    case cdt
    case broker
    case portfolio
    case crypto
    case creditCard = "credit_card"
    case loan
}

extension AccountKind {
    /// Tarjetas y préstamos. Viven en la sección Créditos, no en activos.
    public var isCredit: Bool {
        self == .creditCard || self == .loan
    }
}

public enum CdtStatus: String, Codable, Equatable, Sendable {
    case active
    case matured
    case cancelled
}

public enum DataSource: String, Codable, Equatable, Sendable {
    case manual
    case binance
    case ibkr
}

public struct CdtDetail: Codable, Equatable, Sendable {
    public let principal: String
    public let annualRateEa: String
    public let termDays: Int
    public let startDate: String
    public let maturityDate: String
    public let withholdingTaxRate: String
    public let status: CdtStatus

    public init(
        principal: String,
        annualRateEa: String,
        termDays: Int,
        startDate: String,
        maturityDate: String,
        withholdingTaxRate: String,
        status: CdtStatus
    ) {
        self.principal = principal
        self.annualRateEa = annualRateEa
        self.termDays = termDays
        self.startDate = startDate
        self.maturityDate = maturityDate
        self.withholdingTaxRate = withholdingTaxRate
        self.status = status
    }
}

public struct Account: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let kind: AccountKind
    public let parentId: String?
    public let institution: String?
    public let currency: CurrencyCode
    public let isLiability: Bool
    public let ownBalance: String
    public let currentDebt: String?
    public let creditLimit: String?
    public let cardType: String?
    public let billingDay: Int?
    public let dueDay: Int?
    /// Tasa E.A. de la cajita. Null en los demás tipos.
    public let annualRateEa: String?
    public let source: DataSource
    public let externalRef: String?
    public let archivedAt: String?
    public let cdt: CdtDetail?
}

/// Nodo del árbol de activos y pasivos. Decodifica la cuenta plana y le suma sus saldos en moneda nativa.
/// Solo decodifica: la app nunca envía el árbol completo.
public struct AccountTreeNode: Decodable, Equatable, Sendable {
    public let account: Account
    /// Valor propio neto en moneda nativa: activo propio menos deuda propia.
    public let ownBalanceNative: String
    /// Valor del subárbol en moneda nativa.
    public var subtreeBalanceNative: String
    public var children: [AccountTreeNode]

    public var kind: AccountKind { account.kind }

    private enum CodingKeys: String, CodingKey {
        case ownBalanceNative, subtreeBalanceNative, children
    }

    public init(from decoder: any Decoder) throws {
        account = try Account(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ownBalanceNative = try container.decode(String.self, forKey: .ownBalanceNative)
        subtreeBalanceNative = try container.decode(String.self, forKey: .subtreeBalanceNative)
        children = try container.decode([AccountTreeNode].self, forKey: .children)
    }
}

/// Tarjeta o préstamo. Importes en su moneda y en la nativa. Null donde no aplica (cupo de un préstamo).
public struct CreditProduct: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let kind: AccountKind
    public let institution: String?
    public let cardType: String?
    public let parentId: String?
    public let currency: CurrencyCode
    public let creditLimit: String?
    public let currentDebt: String
    public let available: String?
    public let creditLimitNative: String?
    public let currentDebtNative: String
    public let availableNative: String?
}

/// Totales de la sección Créditos en moneda nativa.
public struct CreditTotals: Codable, Equatable, Sendable {
    public let creditLimit: String
    public let currentDebt: String
    public let available: String
}

public struct CreditsSection: Codable, Equatable, Sendable {
    public let products: [CreditProduct]
    public let totals: CreditTotals
}

/// Respuesta de /api/accounts. `roots` incluye los créditos; la vista de activos los quita con `withoutCreditNodes`.
public struct AccountsResponse: Decodable, Equatable, Sendable {
    public let nativeCurrency: CurrencyCode
    public let summary: AccountTreeSummary
    public let roots: [AccountTreeNode]
    public let accounts: [Account]
    public let credits: CreditsSection
}

public enum TransactionType: String, Codable, Equatable, Sendable, CaseIterable {
    case income
    case expense
    case transfer
    case yield
    case fee
    case valuationAdjustment = "valuation_adjustment"
}

public struct Transaction: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let type: TransactionType
    public let amount: String
    public let currency: CurrencyCode
    public let fxRateToNative: String?
    public let occurredAt: String
    public let description: String?
    public let category: String?
    public let fromAccountId: String?
    public let toAccountId: String?
    public let counterparty: String?
    public let supportUrl: String?
    public let taxCategory: String?
    public let transferGroupId: String?
    public let source: DataSource
    public let externalId: String?
}

// MARK: - Escrituras
// Toda escritura lleva idempotencyKey. Los campos opcionales son `var` con valor nil: nil no se envía.

public struct CreateAccountRequest: Encodable, Equatable, Sendable {
    public let name: String
    public let kind: AccountKind
    public let currency: CurrencyCode
    public let idempotencyKey: String
    public var parentId: String?
    public var institution: String?
    public var isLiability: Bool?
    public var ownBalance: String?
    public var currentDebt: String?
    public var creditLimit: String?
    public var cardType: String?
    public var billingDay: Int?
    public var dueDay: Int?
    public var annualRateEa: String?
    public var cdt: CdtDetail?

    public init(name: String, kind: AccountKind, currency: CurrencyCode, idempotencyKey: String) {
        self.name = name
        self.kind = kind
        self.currency = currency
        self.idempotencyKey = idempotencyKey
    }
}

/// Edición parcial. Los campos que admiten null usan `NullablePatch`: `.null` los borra.
public struct UpdateAccountRequest: Encodable, Equatable, Sendable {
    public let id: String
    public let idempotencyKey: String
    public var name: String?
    public var kind: AccountKind?
    public var currency: CurrencyCode?
    /// Null mueve la cuenta a la raíz.
    public var parentId: NullablePatch<String>?
    public var institution: NullablePatch<String>?
    public var isLiability: Bool?
    public var ownBalance: String?
    public var currentDebt: String?
    public var creditLimit: NullablePatch<String>?
    public var cardType: NullablePatch<String>?
    public var billingDay: NullablePatch<Int>?
    public var dueDay: NullablePatch<Int>?
    public var annualRateEa: NullablePatch<String>?
    public var cdt: CdtDetail?

    public init(id: String, idempotencyKey: String) {
        self.id = id
        self.idempotencyKey = idempotencyKey
    }
}

public struct CreateTransactionRequest: Encodable, Equatable, Sendable {
    public let idempotencyKey: String
    public let type: TransactionType
    public let amount: String
    public let currency: CurrencyCode
    public let occurredAt: String
    public var fxRateToNative: String?
    public var description: String?
    public var category: String?
    public var fromAccountId: String?
    public var toAccountId: String?
    public var counterparty: String?
    public var supportUrl: String?
    public var taxCategory: String?

    public init(
        idempotencyKey: String,
        type: TransactionType,
        amount: String,
        currency: CurrencyCode,
        occurredAt: String
    ) {
        self.idempotencyKey = idempotencyKey
        self.type = type
        self.amount = amount
        self.currency = currency
        self.occurredAt = occurredAt
    }
}

/// Orden de un nivel del árbol. `parentId` nil es el nivel de las raíces. La clave debe enviarse aunque sea null.
public struct ReorderAccountsRequest: Encodable, Equatable, Sendable {
    public let parentId: String?
    public let accountIds: [String]
    public let idempotencyKey: String

    public init(parentId: String?, accountIds: [String], idempotencyKey: String) {
        self.parentId = parentId
        self.accountIds = accountIds
        self.idempotencyKey = idempotencyKey
    }

    private enum CodingKeys: String, CodingKey {
        case parentId, accountIds, idempotencyKey
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        if let parentId {
            try container.encode(parentId, forKey: .parentId)
        } else {
            try container.encodeNil(forKey: .parentId)
        }
        try container.encode(accountIds, forKey: .accountIds)
        try container.encode(idempotencyKey, forKey: .idempotencyKey)
    }
}
