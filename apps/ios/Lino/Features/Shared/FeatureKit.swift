import LinoCore
import SwiftUI

// Piezas compartidas por las pantallas de Features: periodo, tarjetas, errores y lectura de montos.

/// Lectura de texto decimal. Los montos que se muestran siguen por LinoFormat. Double solo sirve para dibujar.
enum LinoValues {
    private static let posix = Locale(identifier: "en_US_POSIX")
    private static let numberPattern = #"^\d+(\.\d+)?$"#
    private static let signedNumberPattern = #"^-?\d+(\.\d+)?$"#

    static func decimal(_ text: String) -> Decimal? {
        Decimal(string: text, locale: posix)
    }

    /// Un texto con "-" al inicio es negativo. El cero no lleva signo.
    static func isNegative(_ text: String) -> Bool {
        text.hasPrefix("-")
    }

    /// Valor para Swift Charts. No se usa para mostrar montos.
    static func plottable(_ text: String) -> Double? {
        decimal(text).map { NSDecimalNumber(decimal: $0).doubleValue }
    }

    /// Fracción a porcentaje de texto: "0.105" -> "10.5". Nil si el texto no es decimal.
    static func percentText(fromFraction text: String) -> String? {
        guard let value = decimal(text) else { return nil }
        return "\(value * 100)"
    }

    /// Normaliza lo que escribe la persona: coma o punto decimal. Nil si no es un número válido.
    static func amountInput(_ text: String, allowNegative: Bool) -> String? {
        let normalized = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
        let pattern = allowNegative ? signedNumberPattern : numberPattern
        guard normalized.range(of: pattern, options: .regularExpression) != nil else { return nil }
        return normalized
    }

    /// "2027-01-01" a fecha del calendario local. Sirve para DatePicker y para el eje de Charts.
    static func civilDate(_ text: String) -> Date? {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Calendar(identifier: .gregorian).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    /// Día civil "YYYY-MM-DD" de una fecha elegida en un DatePicker.
    static func dayString(_ date: Date) -> String {
        let parts = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: date)
        guard let year = parts.year, let month = parts.month, let day = parts.day else { return "" }
        return "\(year)-\(twoDigits(month))-\(twoDigits(day))"
    }

    /// Instante actual en ISO 8601 con zona, para `occurredAt`.
    static func nowInstant() -> String {
        ISO8601DateFormatter().string(from: Date())
    }

    private static func twoDigits(_ number: Int) -> String {
        number < 10 ? "0\(number)" : "\(number)"
    }
}

extension LinoPalette {
    /// Color de una variación: positivo, negativo o neutro según el signo del texto.
    /// `onHero` usa los tonos del hero, que cambian en el tema BuckMe.
    func variationColor(_ text: String, onHero: Bool = false) -> Color {
        if LinoValues.isNegative(text) { return onHero ? heroNegativo : statusNegative }
        if LinoValues.decimal(text) == 0 { return textSecondary }
        return onHero ? heroPositivo : statusPositive
    }
}

/// Periodos que usan Inicio y Análisis. El nombre completo va en accesibilidad.
struct PeriodPicker: View {
    @Binding var selection: PeriodKey
    @Environment(\.linoPalette) private var palette

    init(selection: Binding<PeriodKey>) {
        _selection = selection
    }

    private struct Option: Identifiable, Sendable {
        let key: PeriodKey
        let short: String
        let full: String
        var id: PeriodKey { key }
    }

    private static let options: [Option] = [
        Option(key: .oneWeek, short: "Semana", full: "Última semana"),
        Option(key: .oneMonth, short: "Mes", full: "Último mes"),
        Option(key: .monthToDate, short: "MTD", full: "Mes a la fecha"),
        Option(key: .oneYear, short: "Año", full: "Último año"),
        Option(key: .yearToDate, short: "YTD", full: "Año a la fecha"),
    ]

    var body: some View {
        ScrollView(.horizontal) {
            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 8) {
                    ForEach(Self.options) { option in
                        chip(option)
                    }
                }
                .padding(.horizontal)
            }
        }
        .scrollIndicators(.hidden)
    }

    private func chip(_ option: Option) -> some View {
        let isSelected = option.key == selection
        return Button {
            selection = option.key
        } label: {
            Text(option.short)
                .font(.subheadline.weight(.semibold))
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .foregroundStyle(isSelected ? palette.textoSobreAcento : palette.textPrimary)
        }
        .buttonStyle(.plain)
        .glassEffect(
            isSelected ? .regular.tint(palette.accent).interactive() : .regular.interactive(),
            in: .capsule
        )
        .accessibilityLabel(option.full)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

extension View {
    /// Tarjeta de superficie del tema con esquina continua. Sin sombra: la jerarquía la dan el color y el espacio.
    func surfaceCard(_ palette: LinoPalette) -> some View {
        self
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.bgSurface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}

/// Estado de error con botón para reintentar. El mensaje viene de AppState.message(for:).
struct LoadErrorView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("No pudimos cargar esto", systemImage: "exclamationmark.triangle")
        } description: {
            Text(message)
        } actions: {
            Button("Reintentar", action: retry)
                .buttonStyle(.glassProminent)
        }
    }
}
