import Foundation

/// Formato es-CO para montos, porcentajes y fechas. No usa la configuración regional del dispositivo,
/// así que el resultado es igual en Linux, en Apple y en los tests.
public enum LinoFormat {
    private static let symbols: [String: String] = [
        "COP": "$", "USD": "US$", "EUR": "€", "MXN": "MX$", "BRL": "R$", "GBP": "£",
    ]
    private static let decimals: [String: Int] = [
        "COP": 0, "USD": 2, "EUR": 2, "MXN": 2, "BRL": 2, "GBP": 2,
    ]
    private static let months = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"]
    private static let hiddenText = "••••"
    private static let emptyText = "—"

    /// Monto con símbolo: "$ 1.234.567", "US$ 12,50". `signed` antepone "+" a los positivos.
    /// `hidden` reemplaza el monto por "••••" (ocultar saldos).
    public static func money(
        _ amount: String,
        currency: CurrencyCode,
        signed: Bool = false,
        hidden: Bool = false
    ) -> String {
        if hidden { return hiddenText }
        guard let value = DecimalText.parse(amount) else { return emptyText }

        let scale = decimals[currency] ?? 2
        let rounded = DecimalText.round(value, scale: scale)
        let symbol = symbols[currency] ?? currency
        let body = "\(symbol) \(localized(DecimalText.fixed(rounded.magnitude, scale: scale)))"
        return withSign(body, value: rounded, signed: signed)
    }

    /// Porcentaje de texto con dos decimales: "3.2" -> "3,20 %". Nil muestra un guion.
    public static func percent(_ value: String?, signed: Bool = false) -> String {
        guard let value, let parsed = DecimalText.parse(value) else { return emptyText }
        let rounded = DecimalText.round(parsed, scale: 2)
        let body = "\(localized(DecimalText.fixed(rounded.magnitude, scale: 2))) %"
        return withSign(body, value: rounded, signed: signed)
    }

    /// Puntos porcentuales con una decimal: "1.1" -> "1,1 pp".
    public static func points(_ value: String, signed: Bool = false) -> String {
        guard let parsed = DecimalText.parse(value) else { return emptyText }
        let rounded = DecimalText.round(parsed, scale: 1)
        let body = "\(localized(DecimalText.fixed(rounded.magnitude, scale: 1))) pp"
        return withSign(body, value: rounded, signed: signed)
    }

    /// Fecha civil "2027-01-01" -> "1 ene 2027". Si no es una fecha válida, devuelve el texto original.
    public static func dateOnly(_ date: String) -> String {
        let parts = date.split(separator: "-")
        guard parts.count == 3,
              let year = Int(parts[0]),
              let month = Int(parts[1]), (1...12).contains(month),
              let day = Int(parts[2]), (1...31).contains(day)
        else { return date }
        return "\(day) \(months[month - 1]) \(year)"
    }

    /// Instante ISO 8601 en hora de Bogotá: "2026-12-30T20:04:00.000Z" -> "30 dic 2026, 15:04".
    public static func dateTime(_ iso: String) -> String {
        guard let instant = parseInstant(iso) else { return iso }
        let parts = bogotaCalendar.dateComponents([.year, .month, .day, .hour, .minute], from: instant)
        guard let year = parts.year, let month = parts.month, let day = parts.day,
              let hour = parts.hour, let minute = parts.minute
        else { return iso }
        return "\(day) \(months[month - 1]) \(year), \(twoDigits(hour)):\(twoDigits(minute))"
    }

    /// Día civil de Bogotá (YYYY-MM-DD) para un instante. Por defecto, ahora.
    public static func todayInBogota(now: Date = Date()) -> String {
        let parts = bogotaCalendar.dateComponents([.year, .month, .day], from: now)
        guard let year = parts.year, let month = parts.month, let day = parts.day else { return "" }
        return "\(String(format: "%04d", year))-\(twoDigits(month))-\(twoDigits(day))"
    }

    // MARK: - Ayudas

    private static var bogotaCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/Bogota") ?? TimeZone(secondsFromGMT: -5 * 3600) ?? .gmt
        return calendar
    }

    private static func parseInstant(_ text: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: text) { return date }

        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: text)
    }

    /// Agrega el signo. Un valor redondeado a cero no lleva signo.
    private static func withSign(_ body: String, value: Decimal, signed: Bool) -> String {
        if value < 0 { return "-\(body)" }
        return signed && value != 0 ? "+\(body)" : body
    }

    /// "1234567.50" -> "1.234.567,50". Agrupa miles con punto y usa coma decimal.
    private static func localized(_ fixed: String) -> String {
        let parts = fixed.split(separator: ".", maxSplits: 1)
        let integer = parts.first.map { groupThousands(String($0)) } ?? "0"
        guard parts.count > 1 else { return integer }
        return "\(integer),\(parts[1])"
    }

    private static func groupThousands(_ digits: String) -> String {
        var result = ""
        for (index, character) in digits.enumerated() {
            if index > 0, (digits.count - index) % 3 == 0 { result.append(".") }
            result.append(character)
        }
        return result
    }

    private static func twoDigits(_ number: Int) -> String {
        number < 10 ? "0\(number)" : "\(number)"
    }
}
