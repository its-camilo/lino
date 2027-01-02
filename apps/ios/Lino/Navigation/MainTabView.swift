import SwiftUI

/// Pestañas principales de iOS 26. Cada una tiene su pila de navegación y la barra superior común.
struct MainTabView: View {
    var body: some View {
        TabView {
            Tab("Inicio", systemImage: "house") {
                NavigationStack {
                    InicioView()
                        .linoTopBar()
                }
            }

            Tab("Cuentas", systemImage: "wallet.bifold") {
                NavigationStack {
                    CuentasView()
                        .linoTopBar()
                }
            }

            Tab("Análisis", systemImage: "chart.xyaxis.line") {
                NavigationStack {
                    AnalisisView()
                        .linoTopBar()
                }
            }
        }
    }
}
