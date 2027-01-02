import SwiftUI

/// Logo A de Lino: tres barras ascendentes en un cuadrado redondeado.
/// Geometría de apps/web/src/shell/logo.tsx sobre una cuadrícula de 48 unidades.
struct LinoLogoView: View {
    var size: CGFloat = 48
    @Environment(\.linoPalette) private var palette

    var body: some View {
        Canvas { context, canvasSize in
            let scale = canvasSize.width / 48

            func shape(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, radius: CGFloat) -> Path {
                Path(
                    roundedRect: CGRect(x: x * scale, y: y * scale, width: width * scale, height: height * scale),
                    cornerRadius: radius * scale
                )
            }

            context.fill(shape(0, 0, 48, 48, radius: 12), with: .color(palette.logoFondo))

            // Cada barra: x, y, ancho, alto. De izquierda a derecha.
            let bars: [(x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat)] = [
                (11, 26, 7, 12),
                (20.5, 19, 7, 19),
                (30, 12, 7, 26),
            ]
            for (bar, color) in zip(bars, palette.logoBarras) {
                context.fill(shape(bar.x, bar.y, bar.width, bar.height, radius: 2.5), with: .color(color))
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel("Lino")
    }
}
