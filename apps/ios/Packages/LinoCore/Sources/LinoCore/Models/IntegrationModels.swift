// Integraciones de solo lectura (Binance, IBKR). Lino nunca mueve dinero.

public enum IntegrationProvider: String, Codable, Equatable, Sendable, CaseIterable {
    case binance
    case ibkr
}

public enum IntegrationHealth: String, Codable, Equatable, Sendable {
    case ok
    case error
}

/// Estado de un proveedor. Nunca incluye el payload ni las claves completas.
public struct IntegrationStatus: Codable, Equatable, Sendable {
    public let provider: IntegrationProvider
    public let configured: Bool
    public let keyHint: String?
    public let status: IntegrationHealth?
    public let lastSyncAt: String?
    public let lastError: String?
    public let expiresAt: String?
    /// true si el token IBKR vence en 30 días o menos, o ya venció.
    public let expiresSoon: Bool
}

public struct IntegrationPreviewHolding: Codable, Equatable, Sendable {
    public let assetSymbol: String
    public let quantity: String
    public let currency: CurrencyCode
    public let valueLocal: String?
}

public struct IntegrationPreviewAccount: Codable, Equatable, Sendable {
    public let name: String
    public let currency: CurrencyCode
    public let ownBalance: String
    public let holdings: [IntegrationPreviewHolding]
}

/// Saldos leídos del proveedor en "Probar conexión". No se guarda nada en Lino.
public struct IntegrationPreview: Codable, Equatable, Sendable {
    public let provider: IntegrationProvider
    public let warnings: [String]
    public let accounts: [IntegrationPreviewAccount]
}

/// Resultado de sincronizar. `preview` es null en un reintento idempotente.
public struct IntegrationSyncResult: Codable, Equatable, Sendable {
    public let provider: IntegrationProvider
    public let accounts: Int
    public let holdings: Int
    public let archivedAccounts: Int
    public let warnings: [String]
    public let syncedAt: String
    public let preview: IntegrationPreview?
}
