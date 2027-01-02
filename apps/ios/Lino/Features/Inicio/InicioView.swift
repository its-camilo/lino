import Charts
import LinoCore
import SwiftUI

/// Inicio: saldo del periodo con su variación, evolución de tres series, previsión y TRM.
struct InicioView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette

    @State private var period: PeriodKey = .oneMonth
    @State private var overview: OverviewResponse?
    @State private var errorMessage: String?

    private static let seriesNames = ["Saldo", "Saldo neto", "Poder de compra"]
    private static let forecastOrder: [ForecastTrend] = [.positiva, .estable, .negativa]

    private var hidesBalances: Bool {
        appState.settings?.hideBalances ?? false
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                PeriodPicker(selection: $period)

                if overview != nil, let errorMessage {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(palette.statusNegative)
                }

                if let overview {
                    heroCard(overview)
                    trendCard(overview.series)
                    forecastCard(overview.forecast, currency: overview.nativeCurrency)
                    if let trm = overview.trm {
                        trmFooter(trm)
                    }
                } else if let errorMessage {
                    LoadErrorView(message: errorMessage) {
                        Task { await load() }
                    }
                    .padding(.top, 40)
                } else {
                    ProgressView()
                        .padding(.top, 80)
                }
            }
            .padding(.horizontal)
            .padding(.bottom, 24)
        }
        .background(palette.bgBase.ignoresSafeArea())
        .navigationTitle("Inicio")
        .refreshable { await load() }
        .task(id: period) { await load() }
    }

    // MARK: - Carga

    /// Solo aplica la respuesta si el periodo sigue siendo el mismo. Así una respuesta lenta no pisa la nueva.
    private func load() async {
        let requested = period
        do {
            let result = try await appState.api.fetchOverview(period: requested)
            guard requested == period else { return }
            overview = result
            errorMessage = nil
        } catch is CancellationError {
            return
        } catch {
            guard requested == period else { return }
            errorMessage = AppState.message(for: error)
        }
    }

    // MARK: - Hero

    private func heroCard(_ overview: OverviewResponse) -> some View {
        let current = overview.current
        let currency = overview.nativeCurrency
        return VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Saldo")
                    .font(.subheadline)
                    .foregroundStyle(palette.heroTexto.opacity(0.8))
                Text(LinoFormat.money(current.grossBalance, currency: currency, hidden: hidesBalances))
                    .font(.largeTitle.bold())
                    .monospacedDigit()
            }

            if let variation = overview.variation {
                HStack(spacing: 8) {
                    Text(LinoFormat.money(variation.absoluteChange, currency: currency, signed: true, hidden: hidesBalances))
                    if let percent = variation.percentChange {
                        Text(LinoFormat.percent(percent, signed: true))
                    }
                }
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(palette.variationColor(variation.absoluteChange, onHero: true))
            }

            HStack(spacing: 10) {
                metricChip("Saldo neto", LinoFormat.money(current.netWorth, currency: currency, hidden: hidesBalances))
                metricChip("Poder de compra", LinoFormat.money(current.buyingPower, currency: currency, hidden: hidesBalances))
            }
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(heroBackground)
        .foregroundStyle(palette.heroTexto)
        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
    }

    /// BuckMe usa su gradiente. Claro y Oscuro usan la superficie elevada.
    @ViewBuilder
    private var heroBackground: some View {
        if palette.kind == .buckme {
            LinearGradient(
                colors: [palette.heroGradienteInicio, palette.heroGradienteFin],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        } else {
            palette.bgSurface2
        }
    }

    private func metricChip(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption)
                .foregroundStyle(palette.heroTexto.opacity(0.75))
            Text(value)
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    // MARK: - Gráfico

    private struct TrendPoint: Identifiable {
        let id: String
        let date: Date
        let serie: String
        let value: Double
    }

    private static func trendPoints(_ series: [OverviewPoint]) -> [TrendPoint] {
        var rows: [TrendPoint] = []
        for point in series {
            guard let date = LinoValues.civilDate(point.date) else { continue }
            let values = [
                ("Saldo", point.grossBalance),
                ("Saldo neto", point.netWorth),
                ("Poder de compra", point.buyingPower),
            ]
            for (name, text) in values {
                guard let value = LinoValues.plottable(text) else { continue }
                rows.append(TrendPoint(id: "\(name)-\(point.date)", date: date, serie: name, value: value))
            }
        }
        return rows
    }

    private func trendCard(_ series: [OverviewPoint]) -> some View {
        let points = Self.trendPoints(series)
        return VStack(alignment: .leading, spacing: 12) {
            Text("Evolución")
                .font(.headline)
                .foregroundStyle(palette.textPrimary)
            legend

            if points.isEmpty {
                Text("Todavía no hay historial para este periodo.")
                    .font(.subheadline)
                    .foregroundStyle(palette.textSecondary)
                    .frame(maxWidth: .infinity, minHeight: 120)
            } else {
                Chart(points) { point in
                    LineMark(
                        x: .value("Fecha", point.date),
                        y: .value("Monto", point.value)
                    )
                    .interpolationMethod(.monotone)
                    .lineStyle(StrokeStyle(lineWidth: 2.5))
                    .foregroundStyle(by: .value("Serie", point.serie))

                    if points.count <= 3 {
                        PointMark(
                            x: .value("Fecha", point.date),
                            y: .value("Monto", point.value)
                        )
                        .foregroundStyle(by: .value("Serie", point.serie))
                    }
                }
                .chartForegroundStyleScale(
                    domain: Self.seriesNames,
                    range: [palette.heroLineaSaldo, palette.heroLineaNetoDeudas, palette.heroLineaPoderCompra]
                )
                .chartLegend(.hidden)
                .chartXAxis { AxisMarks(values: .automatic(desiredCount: 4)) }
                .chartYAxis { AxisMarks(position: .leading) }
                .frame(height: 220)
                .accessibilityLabel("Gráfico de saldo, saldo neto y poder de compra en el periodo")
            }
        }
        .surfaceCard(palette)
    }

    private var legend: some View {
        HStack(spacing: 14) {
            legendItem("Saldo", palette.heroLineaSaldo)
            legendItem("Saldo neto", palette.heroLineaNetoDeudas)
            legendItem("Poder de compra", palette.heroLineaPoderCompra)
        }
        .font(.caption)
        .foregroundStyle(palette.textSecondary)
    }

    private func legendItem(_ title: String, _ color: Color) -> some View {
        HStack(spacing: 6) {
            Capsule()
                .fill(color)
                .frame(width: 14, height: 4)
            Text(title)
        }
    }

    // MARK: - Previsión

    private func forecastCard(_ forecast: ForecastResult?, currency: CurrencyCode) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Previsión del saldo neto a 30 días")
                .font(.headline)
                .foregroundStyle(palette.textPrimary)

            HStack(spacing: 8) {
                ForEach(Self.forecastOrder, id: \.self) { trend in
                    trendTile(trend, isActive: trend == forecast?.trend)
                }
            }

            if let forecast {
                VStack(alignment: .leading, spacing: 6) {
                    infoRow("Saldo neto proyectado", LinoFormat.money(forecast.projectedNetWorth, currency: currency, hidden: hidesBalances))
                    infoRow("Cambio mensual estimado", LinoFormat.percent(forecast.monthlyChangePct, signed: true))
                    if let growth = forecast.yieldGrowth {
                        infoRow("Rendimiento de cajitas y CDT", LinoFormat.money(growth.gain, currency: currency, signed: true, hidden: hidesBalances))
                    }
                }
            } else {
                Text("Sin previsión todavía. Hacen falta más días de historial.")
                    .font(.subheadline)
                    .foregroundStyle(palette.textSecondary)
            }
        }
        .surfaceCard(palette)
    }

    private func trendTile(_ trend: ForecastTrend, isActive: Bool) -> some View {
        VStack(spacing: 6) {
            Image(systemName: Self.trendIcon(trend))
                .font(.title3)
            Text(Self.trendName(trend))
                .font(.subheadline.weight(.semibold))
            Text(Self.trendRule(trend))
                .font(.caption2)
                .multilineTextAlignment(.center)
        }
        .padding(10)
        .frame(maxWidth: .infinity, minHeight: 116)
        .foregroundStyle(isActive ? palette.textoSobreAcento : palette.textSecondary)
        .background(
            isActive ? palette.accent : palette.bgSurface2,
            in: RoundedRectangle(cornerRadius: 16, style: .continuous)
        )
        .accessibilityAddTraits(isActive ? .isSelected : [])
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

    private static func trendName(_ trend: ForecastTrend) -> String {
        switch trend {
        case .positiva: "Positiva"
        case .estable: "Estable"
        case .negativa: "Negativa"
        }
    }

    private static func trendRule(_ trend: ForecastTrend) -> String {
        switch trend {
        case .positiva: "Sube más de 1 % al mes"
        case .estable: "Entre −1 % y +1 % al mes"
        case .negativa: "Baja más de 1 % al mes"
        }
    }

    private static func trendIcon(_ trend: ForecastTrend) -> String {
        switch trend {
        case .positiva: "arrow.up.right"
        case .estable: "arrow.right"
        case .negativa: "arrow.down.right"
        }
    }

    // MARK: - TRM

    private func trmFooter(_ trm: TrmInfo) -> some View {
        Text("TRM \(LinoFormat.money(trm.rate, currency: "COP")) por USD · \(LinoFormat.dateOnly(trm.date)) · \(trm.source)")
            .font(.footnote)
            .foregroundStyle(palette.textSecondary)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
    }
}
