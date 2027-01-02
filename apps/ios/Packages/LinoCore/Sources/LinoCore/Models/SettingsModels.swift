// Ajustes del usuario. Espejo de UserSettingsSchema y UpdateUserSettingsInputSchema.

/// Tema visual. `claro` es el por defecto.
public enum LinoThemeKind: String, Codable, Equatable, Sendable, CaseIterable {
    case claro
    case oscuro
    case buckme
}

/// Moneda nativa de la cuenta. En M1 solo COP y USD.
public enum NativeCurrency: String, Codable, Equatable, Sendable, CaseIterable {
    case cop = "COP"
    case usd = "USD"
}

public struct UserSettings: Codable, Equatable, Sendable {
    public let displayName: String?
    public let avatarUrl: String?
    public let nativeCurrency: NativeCurrency
    public let theme: LinoThemeKind
    public let hideBalances: Bool
    public let aiConfirmWrites: Bool
    /// Tasa libre de riesgo manual, E.A. como fracción. Null: se usa la automática.
    public let riskFreeRateEa: String?
}

/// Edición parcial de ajustes. Los campos que admiten null usan `NullablePatch`.
public struct UpdateUserSettingsRequest: Encodable, Equatable, Sendable {
    public let idempotencyKey: String
    public var displayName: NullablePatch<String>?
    public var avatarUrl: NullablePatch<String>?
    public var nativeCurrency: NativeCurrency?
    public var theme: LinoThemeKind?
    public var hideBalances: Bool?
    public var aiConfirmWrites: Bool?
    public var riskFreeRateEa: NullablePatch<String>?

    public init(idempotencyKey: String) {
        self.idempotencyKey = idempotencyKey
    }
}
