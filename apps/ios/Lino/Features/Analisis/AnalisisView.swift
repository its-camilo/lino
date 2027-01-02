import LinoCore
import SwiftUI

/// Análisis: variación del periodo, riesgo y rendimiento, atribución por cuenta y puntaje crediticio.
struct AnalisisView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette

    @State private var period: PeriodKey = .oneMonth
    @State private var analysis: AnalysisResponse?
    @State private var errorMessage: String?

    private var hidesBalances: Bool {
        appState.settings?.hideBalances ?? false
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                PeriodPicker(selection: $period)

                if let analysis {
                    content(analysis)
                } else if let errorMessage {
                    LoadErrorView(message: errorMessage) {
                        Task { await load() }
                    }
                    .padding(.top, 40)
                } else {
                    ProgressView()
                        .padding(.top, 80)
                }

                CreditScoreSectionView()
            }
            .padding(.horizontal)
            .padding(.bottom, 24)
        }
        .background(palette.bgBase.ignoresSafeArea())
        .navigationTitle("Análisis")
        .refreshable { await load() }
        .task(id: period) { await load() }
    }

    /// Solo aplica la respuesta si el periodo sigue siendo el mismo.
    private func load() async {
        let requested = period
        do {
            let result = try await appState.api.fetchAnalysis(period: requested)
            guard requested == period else { return }
            analysis = result
            errorMessage = nil
        } catch is CancellationError {
            return
        } catch {
            guard requested == period else { return }
            if analysis == nil {
                errorMessage = AppState.message(for: error)
            }
        }
    }

    @ViewBuilder
    private func content(_ analysis: AnalysisResponse) -> some View {
        switch analysis.status {
        case .ready:
            summaryCard(analysis)
            riskCard(analysis.risk)
            if let metrics = analysis.metrics {
                projectionCard(metrics.projection, currency: analysis.nativeCurrency)
            }
            attributionCard(analysis.attribution, currency: analysis.nativeCurrency)
        case .sinCuentas, .historialInsuficiente:
            ContentUnavailableView {
                Label("Aún no hay análisis", systemImage: "chart.line.uptrend.xyaxis")
            } description: {
                Text(analysis.message ?? "Hacen falta más días de historial para este periodo.")
            }
            .surfaceCard(palette)
        }
    }

    // MARK: - Resumen

    private func summaryCard(_ analysis: AnalysisResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Variación del periodo")
                .font(.headline)
                .foregroundStyle(palette.textPrimary)

            if let change = analysis.change {
                HStack(spacing: 8) {
                    Text(LinoFormat.money(change, currency: analysis.nativeCurrency, signed: true, hidden: hidesBalances))
                    if let changePct = analysis.changePct {
                        Text(LinoFormat.percent(changePct, signed: true))
                    }
                }
                .font(.title2.weight(.bold))
                .monospacedDigit()
                .foregroundStyle(palette.variationColor(change))
            }

            if let base = analysis.period.baseDate, let end = analysis.period.endDate {
                Text("Del \(LinoFormat.dateOnly(base)) al \(LinoFormat.dateOnly(end))")
                    .font(.caption)
                    .foregroundStyle(palette.textSecondary)
            }

            if let text = analysis.text {
                Text(text)
                    .font(.subheadline)
                    .foregroundStyle(palette.textSecondary)
            }
        }
        .surfaceCard(palette)
    }

    // MARK: - Riesgo y rendimiento

    private func riskCard(_ risk: RiskSection) -> some View {
        let total = risk.total
        return VStack(alignment: .leading, spacing: 14) {
            Text("Riesgo y rendimiento")
                .font(.headline)
                .foregroundStyle(palette.textPrimary)

            Text(Self.riskFreeLine(risk.riskFree))
                .font(.footnote)
                .foregroundStyle(palette.textSecondary)

            indicatorRow("Rendimiento del periodo", total.twr) { value in
                (LinoFormat.percent(value, signed: true), "TWR: sin contar aportes ni retiros.")
            }
            indicatorRow("CAGR", total.cagr) { value in
                (LinoFormat.percent(value, signed: true), "Anualizado.")
            }
            indicatorRow("Volatilidad anualizada", total.volatility) { value in
                (LinoFormat.percent(value), nil)
            }
            indicatorRow("Sharpe", total.sharpe) { value in
                (Self.ratio(value), nil)
            }
            indicatorRow("Sortino", total.sortino) { value in
                (Self.ratio(value), nil)
            }
            indicatorRow("Máximo drawdown", total.maxDrawdown) { detail in
                let since = detail.peakDate.map { "Desde el \(LinoFormat.dateOnly($0))." } ?? ""
                let today = "Hoy: \(LinoFormat.percent(detail.currentPct))."
                let duration = "Duración: \(detail.durationDays) \(detail.durationDays == 1 ? "día" : "días")."
                return (LinoFormat.percent(detail.pct), [since, today, duration].joined(separator: " "))
            }
            indicatorRow("Calmar", total.calmar) { value in
                (Self.ratio(value), nil)
            }
            indicatorRow("Mejor día", total.bestDay) { day in
                (LinoFormat.percent(day.pct, signed: true), LinoFormat.dateOnly(day.date))
            }
            indicatorRow("Peor día", total.worstDay) { day in
                (LinoFormat.percent(day.pct, signed: true), LinoFormat.dateOnly(day.date))
            }
            indicatorRow("Días positivos", total.positiveDays) { value in
                (LinoFormat.percent(value), nil)
            }
        }
        .surfaceCard(palette)
    }

    /// Una fila de indicador. Si no hay datos, muestra cuántos días faltan. Si no aplica, la razón.
    private func indicatorRow<Value>(
        _ title: String,
        _ indicator: IndicatorValue<Value>,
        render: (Value) -> (String, String?)
    ) -> some View {
        let shown = Self.shown(indicator, render: render)
        return VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.subheadline)
                .foregroundStyle(palette.textSecondary)
            Text(shown.value)
                .font(.title3.weight(.semibold))
                .monospacedDigit()
            if let detail = shown.detail {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(palette.textSecondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private static func shown<Value>(
        _ indicator: IndicatorValue<Value>,
        render: (Value) -> (String, String?)
    ) -> (value: String, detail: String?) {
        switch indicator {
        case .ok(let value):
            let result = render(value)
            return (result.0, result.1)
        case .insufficient(let required, let available):
            let unit = required == 1 ? "día" : "días"
            return ("Datos insuficientes", "Necesita \(required) \(unit) (hay \(available)).")
        case .na(let reason):
            return ("No aplica", reason)
        }
    }

    private static func riskFreeLine(_ rate: RiskFreeRate) -> String {
        guard rate.origin != .none, let annual = rate.annualPct else {
            return rate.reason ?? "Sin tasa libre de riesgo."
        }
        let value = LinoFormat.percent(annual)
        switch rate.origin {
        case .manual:
            return "Tasa libre de riesgo: \(value) E.A., valor manual de Perfil → Ajustes."
        case .superfinanciera, .none:
            return "Tasa libre de riesgo: \(value) E.A. Fuente: \(rate.source ?? "Superintendencia Financiera")."
        }
    }

    /// Razones (Sharpe, Sortino, Calmar) sin porcentaje, con dos decimales y coma.
    /// Double aquí solo da formato a un cociente, no a un monto.
    private static func ratio(_ text: String) -> String {
        guard let value = Double(text) else { return text }
        return String(format: "%.2f", value).replacingOccurrences(of: ".", with: ",")
    }

    // MARK: - Proyección

    private func projectionCard(_ projection: PerformanceProjection, currency: CurrencyCode) -> some View {
        let basis = projection.basis == .cagr ? "Tasa compuesta anual (CAGR)" : "Rendimiento del periodo"
        return VStack(alignment: .leading, spacing: 10) {
            Text("Proyección a 30 días")
                .font(.headline)
                .foregroundStyle(palette.textPrimary)
            Text(basis)
                .font(.caption)
                .foregroundStyle(palette.textSecondary)

            infoRow("Tasa usada", LinoFormat.percent(projection.ratePct))
            infoRow("Saldo neto proyectado", LinoFormat.money(projection.projectedNetWorth, currency: currency, hidden: hidesBalances))
            if let gain = projection.yieldGain {
                infoRow("Rendimiento estimado", LinoFormat.money(gain, currency: currency, signed: true, hidden: hidesBalances))
            }
        }
        .surfaceCard(palette)
    }

    private func infoRow(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title)
                .foregroundStyle(palette.textSecondary)
            Spacer(minLength: 8)
            Text(value)
                .fontWeight(.medium)
                .monospacedDigit()
        }
        .font(.subheadline)
    }

    // MARK: - Atribución

    private func attributionCard(_ attribution: Attribution?, currency: CurrencyCode) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Ganancias y pérdidas por cuenta")
                .font(.headline)
                .foregroundStyle(palette.textPrimary)

            if let attribution {
                let nodes = attribution.nodes.sorted {
                    (LinoValues.decimal($0.amount) ?? 0) > (LinoValues.decimal($1.amount) ?? 0)
                }
                if nodes.isEmpty {
                    Text("Sin movimientos en el periodo.")
                        .font(.subheadline)
                        .foregroundStyle(palette.textSecondary)
                }
                ForEach(nodes, id: \.id) { node in
                    attributionRow(node, currency: currency)
                }

                Divider()
                infoRow("Aportes y retiros netos", LinoFormat.money(attribution.externalFlow, currency: currency, signed: true, hidden: hidesBalances))
                infoRow("Efecto cambiario", LinoFormat.money(attribution.fxEffect, currency: currency, signed: true, hidden: hidesBalances))
                infoRow("Sin clasificar", LinoFormat.money(attribution.residual, currency: currency, signed: true, hidden: hidesBalances))
            } else {
                Text("Sin datos de atribución para este periodo.")
                    .font(.subheadline)
                    .foregroundStyle(palette.textSecondary)
            }
        }
        .surfaceCard(palette)
    }

    private func attributionRow(_ node: AttributionNode, currency: CurrencyCode) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(node.name)
                    .font(.subheadline.weight(.medium))
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(LinoFormat.money(node.amount, currency: currency, signed: true, hidden: hidesBalances))
                        .monospacedDigit()
                        .foregroundStyle(palette.variationColor(node.amount))
                    if let points = node.points {
                        Text(LinoFormat.points(points, signed: true))
                            .font(.caption)
                            .foregroundStyle(palette.textSecondary)
                            .monospacedDigit()
                    }
                }
            }

            ForEach(node.assets ?? [], id: \.label) { asset in
                HStack {
                    Text(asset.label)
                    Spacer(minLength: 8)
                    Text(LinoFormat.money(asset.amount, currency: currency, signed: true, hidden: hidesBalances))
                        .monospacedDigit()
                }
                .font(.caption)
                .foregroundStyle(palette.textSecondary)
                .padding(.leading, 12)
            }
        }
    }
}
