import Foundation

/// Errores al leer un texto decimal de la API.
public enum DecimalTextError: Error, Equatable, Sendable {
    case invalid(String)
}

/// Aritmética y redondeo sobre texto decimal. Foundation.Decimal es exacto hasta 38 dígitos.
/// Los montos nunca pasan por Double.
enum DecimalText {
    /// Decimales de MONEY_SCALE en el núcleo web.
    static let moneyScale = 4

    private static let posix = Locale(identifier: "en_US_POSIX")

    /// Acepta solo "-"? dígitos ("." dígitos)?. Rechaza exponentes, espacios y signo "+".
    static func parse(_ text: String) -> Decimal? {
        let unsigned = text.hasPrefix("-") ? String(text.dropFirst()) : text
        let parts = unsigned.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 2, parts.allSatisfy(isDigits) else { return nil }
        return Decimal(string: text, locale: posix)
    }

    /// Redondeo a `scale` decimales, mitad lejos del cero. Cero nunca sale con signo.
    static func round(_ value: Decimal, scale: Int) -> Decimal {
        var input = value
        var result = Decimal()
        NSDecimalRound(&result, &input, scale, .plain)
        return result == 0 ? 0 : result
    }

    /// Texto con exactamente `scale` decimales. Redondea antes de escribir.
    static func fixed(_ value: Decimal, scale: Int) -> String {
        let rounded = round(value, scale: scale)
        let parts = "\(rounded.magnitude)".split(separator: ".", maxSplits: 1)
        let integer = parts.first.map(String.init) ?? "0"
        var fraction = parts.count > 1 ? String(parts[1]) : ""
        fraction += String(repeating: "0", count: max(0, scale - fraction.count))
        let sign = rounded < 0 ? "-" : ""
        return scale == 0 ? sign + integer : "\(sign)\(integer).\(fraction)"
    }

    /// Suma exacta de textos decimales, a MONEY_SCALE. Un texto inválido lanza error.
    static func sum(_ texts: [String]) throws -> String {
        var total = Decimal(0)
        for text in texts {
            guard let value = parse(text) else { throw DecimalTextError.invalid(text) }
            total += value
        }
        return fixed(total, scale: moneyScale)
    }

    private static func isDigits(_ part: Substring) -> Bool {
        !part.isEmpty && part.allSatisfy { $0 >= "0" && $0 <= "9" }
    }
}
