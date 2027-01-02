import SwiftUI

extension View {
    /// Agrega la barra superior de Lino a una pantalla dentro de una NavigationStack.
    func linoTopBar() -> some View {
        modifier(TopBarModifier())
    }
}

/// Barra superior al estilo de Nu. Izquierda: foto de perfil. Derecha: asistente y ocultar saldos.
struct TopBarModifier: ViewModifier {
    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette
    @State private var showsProfile = false
    @State private var showsAssistant = false

    private var hidesBalances: Bool {
        appState.settings?.hideBalances ?? false
    }

    func body(content: Content) -> some View {
        content
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        showsProfile = true
                    } label: {
                        avatar
                    }
                    .accessibilityLabel("Perfil")
                }

                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showsAssistant = true
                    } label: {
                        Image(systemName: "sparkles")
                    }
                    .accessibilityLabel("Asistente")
                }

                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await appState.toggleHideBalances() }
                    } label: {
                        Image(systemName: hidesBalances ? "eye.slash" : "eye")
                    }
                    .accessibilityLabel(hidesBalances ? "Mostrar saldos" : "Ocultar saldos")
                }
            }
            .sheet(isPresented: $showsProfile) {
                PerfilSheetView()
            }
            .sheet(isPresented: $showsAssistant) {
                AsistenteView()
            }
    }

    private var avatar: some View {
        AsyncImage(url: avatarURL) { phase in
            if let image = phase.image {
                image
                    .resizable()
                    .scaledToFill()
            } else {
                initialBadge
            }
        }
        .frame(width: 30, height: 30)
        .clipShape(Circle())
    }

    private var initialBadge: some View {
        ZStack {
            palette.accent
            Text(initial)
                .font(.footnote.bold())
                .foregroundStyle(palette.textoSobreAcento)
        }
    }

    private var avatarURL: URL? {
        guard let value = appState.settings?.avatarUrl else { return nil }
        return URL(string: value)
    }

    /// Primera letra del nombre, o "L" si no hay nombre.
    private var initial: String {
        let name = appState.settings?.displayName?.trimmingCharacters(in: .whitespaces) ?? ""
        return name.first.map { String($0).uppercased() } ?? "L"
    }
}
