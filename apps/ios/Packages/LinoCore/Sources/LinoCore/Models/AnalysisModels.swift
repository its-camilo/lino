// Análisis: respuesta de /api/analysis. Espejo de AnalysisResponseSchema en packages/contracts.

public enum AnalysisStatus: String, Codable, Equatable, Sendable {
    case ready
    case sinCuentas = "sin_cuentas"
    case historialInsuficiente = "historial_insuficiente"
}

public struct AnalysisPeriod: Codable, Equatable, Sendable {
    public let key: PeriodKey
    public let start: String
    public let end: String
    /// Foto de la que parte la variación. Null sin historial suficiente.
    public let baseDate: String?
    /// Foto o día en que termina. Null sin historial suficiente.
    public let endDate: String?
    /// true si el final es hoy: saldos y flujos de hoy se leen en vivo.
    public let live: Bool
}

/// Aporte de un activo dentro de la fila de un nodo. Los efectos son null para el efectivo.
public struct AttributionAsset: Codable, Equatable, Sendable {
    public let label: String
    public let amount: String
    public let quantityEffect: String?
    public let priceEffect: String?
}

/// Fila del reparto por cuenta. `amount` es el aporte propio; `subtreeAmount` incluye a los hijos y solo informa.
public struct AttributionNode: Codable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let performance: String
    public let transfers: String
    public let amount: String
    public let subtreeAmount: String
    public let points: String?
    public let assets: [AttributionAsset]?
    public let assetsNote: String?
    public let children: [AttributionNode]
}

/// Componente de la cascada: un nodo, el efecto cambiario, los flujos externos o "otros".
public struct AttributionComponent: Codable, Equatable, Sendable {
    public let label: String
    public let amount: String
    public let points: String?
}

public struct Attribution: Codable, Equatable, Sendable {
    public let nodes: [AttributionNode]
    public let externalFlow: String
    public let fxEffect: String
    public let residual: String
}

public struct PerformanceProjection: Codable, Equatable, Sendable {
    public let basis: ProjectionBasis
    public let ratePct: String
    public let projectedNetWorth: String
    public let yieldGain: String?
}

public enum ProjectionBasis: String, Codable, Equatable, Sendable {
    case cagr
    case twrPeriodo = "twr_periodo"
}

public struct PerformanceMetrics: Codable, Equatable, Sendable {
    public let days: Int
    public let absoluteChange: String
    public let twrPct: String
    public let maxDrawdownPct: String
    public let currentDrawdownPct: String
    public let cagrPct: String?
    public let projection: PerformanceProjection
    public let skippedDays: Int
}

public struct AnalysisForecast: Codable, Equatable, Sendable {
    public let trend: ForecastTrend
    public let monthlyChangePct: String?
    public let projectedNetWorth: String
    public let yieldGrowth: YieldGrowth?
}

public struct AnalysisSeriesPoint: Codable, Equatable, Sendable {
    public let date: String
    public let grossBalance: String
    public let netWorth: String
    public let buyingPower: String
}

/// Un indicador con su estado. Se decodifica según "status":
/// "ok" trae `value`; "insufficient" trae los días requeridos y disponibles; "na" trae la razón.
public enum IndicatorValue<Value: Codable & Equatable & Sendable>: Codable, Equatable, Sendable {
    case ok(Value)
    case insufficient(required: Int, available: Int)
    case na(reason: String)

    private enum CodingKeys: String, CodingKey {
        case status, value, required, available, reason
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(String.self, forKey: .status) {
        case "ok":
            self = .ok(try container.decode(Value.self, forKey: .value))
        case "insufficient":
            self = .insufficient(
                required: try container.decode(Int.self, forKey: .required),
                available: try container.decode(Int.self, forKey: .available)
            )
        case "na":
            self = .na(reason: try container.decode(String.self, forKey: .reason))
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .status,
                in: container,
                debugDescription: "Estado de indicador desconocido"
            )
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .ok(let value):
            try container.encode("ok", forKey: .status)
            try container.encode(value, forKey: .value)
        case .insufficient(let required, let available):
            try container.encode("insufficient", forKey: .status)
            try container.encode(required, forKey: .required)
            try container.encode(available, forKey: .available)
        case .na(let reason):
            try container.encode("na", forKey: .status)
            try container.encode(reason, forKey: .reason)
        }
    }
}

public struct MaxDrawdownDetail: Codable, Equatable, Sendable {
    public let pct: String
    /// Caída actual desde el máximo del periodo.
    public let currentPct: String
    /// Null si no hubo caídas.
    public let peakDate: String?
    public let recoveryDate: String?
    public let ongoing: Bool
    public let durationDays: Int
}

public struct DayReturnDetail: Codable, Equatable, Sendable {
    public let pct: String
    public let date: String
}

public struct RiskIndicators: Codable, Equatable, Sendable {
    /// Días con retorno definido, sin contar intervalos de varios días.
    public let returnDays: Int
    /// Días de retorno de un solo día: la muestra de volatilidad, Sharpe, Sortino y días positivos.
    public let sampleDays: Int
    /// Días sin retorno definido.
    public let skippedDays: Int
    public let twr: IndicatorValue<String>
    public let cagr: IndicatorValue<String>
    public let volatility: IndicatorValue<String>
    public let sharpe: IndicatorValue<String>
    public let sortino: IndicatorValue<String>
    public let maxDrawdown: IndicatorValue<MaxDrawdownDetail>
    public let calmar: IndicatorValue<String>
    public let bestDay: IndicatorValue<DayReturnDetail>
    public let worstDay: IndicatorValue<DayReturnDetail>
    public let positiveDays: IndicatorValue<String>
}

public enum RiskFreeRateOrigin: String, Codable, Equatable, Sendable {
    case manual
    case superfinanciera
    case none
}

/// Tasa libre de riesgo para Sharpe y Sortino. Sin origen verificado, esos dos indicadores no aplican.
public struct RiskFreeRate: Codable, Equatable, Sendable {
    public let origin: RiskFreeRateOrigin
    /// Tasa E.A. en porcentaje con 4 decimales. Null si no hay tasa.
    public let annualPct: String?
    public let asOf: String?
    public let source: String?
    public let reason: String?
}

public struct RiskAccount: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let indicators: RiskIndicators
}

public struct RiskSection: Codable, Equatable, Sendable {
    public let riskFree: RiskFreeRate
    public let total: RiskIndicators
    /// Solo cuentas que no son pasivos raíz. Orden alfabético.
    public let accounts: [RiskAccount]
}

public struct AnalysisResponse: Codable, Equatable, Sendable {
    public let period: AnalysisPeriod
    public let nativeCurrency: CurrencyCode
    public let status: AnalysisStatus
    public let message: String?
    public let startValue: String?
    public let endValue: String?
    public let change: String?
    public let changePct: String?
    public let text: String?
    public let components: [AttributionComponent]
    public let attribution: Attribution?
    public let metrics: PerformanceMetrics?
    public let risk: RiskSection
    public let forecast: AnalysisForecast?
    public let series: [AnalysisSeriesPoint]
}
