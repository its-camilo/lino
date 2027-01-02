import LinoCore
import SwiftUI

/// Colores de un tema para las vistas. Cada valor sale de `LinoTokens` (generado desde tokens.json).
/// Claro y oscuro no definen los tokens hero, logo ni texto sobre acento. Usan los mismos respaldos que la web.
struct LinoPalette: Equatable, Sendable {
    let kind: LinoThemeKind

    let bgBase: Color
    let bgSurface: Color
    let bgSurface2: Color
    let bgSidebar: Color
    let textPrimary: Color
    let textSecondary: Color
    let borderDefault: Color
    let accent: Color
    let statusPositive: Color
    let statusNegative: Color
    let chartSaldo: Color
    let chartNetoDeudas: Color
    let chartPoderCompra: Color

    let heroGradienteInicio: Color
    let heroGradienteFin: Color
    let heroTexto: Color
    let heroPositivo: Color
    let heroNegativo: Color
    let heroLineaSaldo: Color
    let heroLineaNetoDeudas: Color
    let heroLineaPoderCompra: Color
    let textoSobreAcento: Color

    let logoFondo: Color
    let logoBarras: [Color]

    /// Oscuro usa la apariencia oscura del sistema. Claro y buckme, la clara.
    var colorScheme: ColorScheme {
        kind == .oscuro ? .dark : .light
    }

    static func make(_ kind: LinoThemeKind) -> LinoPalette {
        switch kind {
        case .claro: .claro
        case .oscuro: .oscuro
        case .buckme: .buckme
        }
    }
}

extension LinoPalette {
    static let claro = LinoPalette(
        kind: .claro,
        bgBase: LinoTokens.Claro.bgBase,
        bgSurface: LinoTokens.Claro.bgSurface,
        bgSurface2: LinoTokens.Claro.bgSurface2,
        bgSidebar: LinoTokens.Claro.bgSidebar,
        textPrimary: LinoTokens.Claro.textPrimary,
        textSecondary: LinoTokens.Claro.textSecondary,
        borderDefault: LinoTokens.Claro.borderDefault,
        accent: LinoTokens.Claro.accent,
        statusPositive: LinoTokens.Claro.statusPositive,
        statusNegative: LinoTokens.Claro.statusNegative,
        chartSaldo: LinoTokens.Claro.chartSaldo,
        chartNetoDeudas: LinoTokens.Claro.chartNetoDeudas,
        chartPoderCompra: LinoTokens.Claro.chartPoderCompra,
        heroGradienteInicio: LinoTokens.Claro.accent,
        heroGradienteFin: LinoTokens.Claro.bgSurface2,
        heroTexto: LinoTokens.Claro.textPrimary,
        heroPositivo: LinoTokens.Claro.statusPositive,
        heroNegativo: LinoTokens.Claro.statusNegative,
        heroLineaSaldo: LinoTokens.Claro.textPrimary,
        heroLineaNetoDeudas: LinoTokens.Claro.chartNetoDeudas,
        heroLineaPoderCompra: LinoTokens.Claro.chartPoderCompra,
        textoSobreAcento: LinoTokens.Claro.bgSurface,
        logoFondo: LinoTokens.Claro.accent,
        logoBarras: [LinoTokens.Claro.bgSurface2, LinoTokens.Claro.bgSurface, LinoTokens.Claro.bgBase]
    )

    static let oscuro = LinoPalette(
        kind: .oscuro,
        bgBase: LinoTokens.Oscuro.bgBase,
        bgSurface: LinoTokens.Oscuro.bgSurface,
        bgSurface2: LinoTokens.Oscuro.bgSurface2,
        bgSidebar: LinoTokens.Oscuro.bgSidebar,
        textPrimary: LinoTokens.Oscuro.textPrimary,
        textSecondary: LinoTokens.Oscuro.textSecondary,
        borderDefault: LinoTokens.Oscuro.borderDefault,
        accent: LinoTokens.Oscuro.accent,
        statusPositive: LinoTokens.Oscuro.statusPositive,
        statusNegative: LinoTokens.Oscuro.statusNegative,
        chartSaldo: LinoTokens.Oscuro.chartSaldo,
        chartNetoDeudas: LinoTokens.Oscuro.chartNetoDeudas,
        chartPoderCompra: LinoTokens.Oscuro.chartPoderCompra,
        heroGradienteInicio: LinoTokens.Oscuro.accent,
        heroGradienteFin: LinoTokens.Oscuro.bgSurface2,
        heroTexto: LinoTokens.Oscuro.textPrimary,
        heroPositivo: LinoTokens.Oscuro.statusPositive,
        heroNegativo: LinoTokens.Oscuro.statusNegative,
        heroLineaSaldo: LinoTokens.Oscuro.textPrimary,
        heroLineaNetoDeudas: LinoTokens.Oscuro.chartNetoDeudas,
        heroLineaPoderCompra: LinoTokens.Oscuro.chartPoderCompra,
        textoSobreAcento: LinoTokens.Oscuro.bgSurface,
        logoFondo: LinoTokens.Oscuro.accent,
        logoBarras: [LinoTokens.Oscuro.bgSurface2, LinoTokens.Oscuro.bgSurface, LinoTokens.Oscuro.bgBase]
    )

    static let buckme = LinoPalette(
        kind: .buckme,
        bgBase: LinoTokens.Buckme.bgBase,
        bgSurface: LinoTokens.Buckme.bgSurface,
        bgSurface2: LinoTokens.Buckme.bgSurface2,
        bgSidebar: LinoTokens.Buckme.bgSidebar,
        textPrimary: LinoTokens.Buckme.textPrimary,
        textSecondary: LinoTokens.Buckme.textSecondary,
        borderDefault: LinoTokens.Buckme.borderDefault,
        accent: LinoTokens.Buckme.accent,
        statusPositive: LinoTokens.Buckme.statusPositive,
        statusNegative: LinoTokens.Buckme.statusNegative,
        chartSaldo: LinoTokens.Buckme.chartSaldo,
        chartNetoDeudas: LinoTokens.Buckme.chartNetoDeudas,
        chartPoderCompra: LinoTokens.Buckme.chartPoderCompra,
        heroGradienteInicio: LinoTokens.Buckme.heroGradienteInicio,
        heroGradienteFin: LinoTokens.Buckme.heroGradienteFin,
        heroTexto: LinoTokens.Buckme.heroTexto,
        heroPositivo: LinoTokens.Buckme.heroPositivo,
        heroNegativo: LinoTokens.Buckme.heroNegativo,
        heroLineaSaldo: LinoTokens.Buckme.heroLineaSaldo,
        heroLineaNetoDeudas: LinoTokens.Buckme.heroLineaNetoDeudas,
        heroLineaPoderCompra: LinoTokens.Buckme.heroLineaPoderCompra,
        textoSobreAcento: LinoTokens.Buckme.textoSobreAcento,
        logoFondo: LinoTokens.Buckme.logoFondo,
        logoBarras: LinoTokens.Buckme.logoBarras
    )
}

private struct LinoPaletteKey: EnvironmentKey {
    static let defaultValue = LinoPalette.claro
}

extension EnvironmentValues {
    /// Paleta del tema activo. AppState la inyecta en la raíz de la vista.
    var linoPalette: LinoPalette {
        get { self[LinoPaletteKey.self] }
        set { self[LinoPaletteKey.self] = newValue }
    }
}
