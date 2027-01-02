import SwiftUI

/// Punto de entrada. Elige entre carga, inicio de sesión y las pestañas según el estado de la sesión.
@main
struct LinoApp: App {
    @State private var appState = AppState()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(appState)
                .environment(\.linoPalette, appState.palette)
                .tint(appState.palette.accent)
                .preferredColorScheme(appState.palette.colorScheme)
                .task { await appState.bootstrap() }
        }
    }
}

private struct RootView: View {
    @Environment(AppState.self) private var appState

    var body: some View {
        switch appState.authState {
        case .loading:
            ZStack {
                appState.palette.bgBase.ignoresSafeArea()
                ProgressView()
            }
        case .unauthenticated:
            AuthView()
        case .authenticated:
            MainTabView()
        }
    }
}
