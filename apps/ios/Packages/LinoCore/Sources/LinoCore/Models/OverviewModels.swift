// Inicio: respuesta de /api/overview. Montos y tasas como texto decimal; fechas como YYYY-MM-DD.

/// Periodo del selector de Inicio y Análisis.
public enum PeriodKey: String, Codable, Equatable, Sendable, CaseIterable {
    case oneWeek = "1S"
    case oneMonth = "1M"
    case monthToDate = "MTD"
    case oneYear = "1A"
    case yearToDate = "YTD"
    case custom
}

/// Totales del patrimonio en moneda nativa.
public struct AccountTreeSummary: Codable, Equatable, Sendable {
    public let grossBalance: String
    public let totalDebt: String
    public let netWorth: String
    public let availableCredit: String
    public let buyingPower: String
}

public struct OverviewPeriod: Codable, Equatable, Sendable {
    public let key: PeriodKey
    public let start: String
    public let end: String
}

public struct OverviewPoint: Codable, Equatable, Sendable {
    public let date: String
    public let grossBalance: String
    public let netWorth: String
    public let buyingPower: String
}

/// Variación del patrimonio entre el primer y el último snapshot del periodo.
public struct VariationResult: Codable, Equatable, Sendable {
    public let startValue: String
    public let endValue: String
    public let absoluteChange: String
    /// Null si el valor inicial es cero.
    public let percentChange: String?
}

public enum ForecastTrend: String, Codable, Equatable, Sendable {
    case positiva
    case estable
    case negativa
}

/// Crecimiento por rendimiento de cajitas y CDT.
public struct YieldGrowth: Codable, Equatable, Sendable {
    public let balance: String
    public let gain: String
}

public struct ForecastResult: Codable, Equatable, Sendable {
    public let trend: ForecastTrend
    public let monthlyChangePct: String?
    public let projectedNetWorth: String
    public let yieldGrowth: YieldGrowth?
}

/// TRM oficial del día. `rate` son COP por USD.
public struct TrmInfo: Codable, Equatable, Sendable {
    public let date: String
    public let rate: String
    public let source: String
}

public struct OverviewResponse: Codable, Equatable, Sendable {
    public let period: OverviewPeriod
    public let nativeCurrency: CurrencyCode
    public let current: AccountTreeSummary
    public let series: [OverviewPoint]
    public let variation: VariationResult?
    public let forecast: ForecastResult?
    public let trm: TrmInfo?
}
