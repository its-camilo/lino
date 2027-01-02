import SwiftUI

/// Pantalla de inicio de sesión con Google. No hay contraseñas ni registro por correo.
struct AuthView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette

    var body: some View {
        ZStack {
            palette.bgBase.ignoresSafeArea()

            VStack(spacing: 24) {
                Spacer()

                LinoLogoView(size: 96)

                VStack(spacing: 8) {
                    Text("Lino")
                        .font(.largeTitle.bold())
                        .foregroundStyle(palette.textPrimary)
                    Text("Tus finanzas personales, en un solo lugar.")
                        .font(.body)
                        .foregroundStyle(palette.textSecondary)
                        .multilineTextAlignment(.center)
                }

                Spacer()

                if let message = appState.errorMessage {
                    Text(message)
                        .font(.subheadline)
                        .foregroundStyle(palette.statusNegative)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                }

                Button {
                    Task { await appState.signIn() }
                } label: {
                    HStack(spacing: 10) {
                        if appState.isSigningIn {
                            ProgressView()
                                .tint(palette.textoSobreAcento)
                        }
                        Text("Continuar con Google")
                            .font(.headline)
                    }
                    .foregroundStyle(palette.textoSobreAcento)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.glassProminent)
                .tint(palette.accent)
                .disabled(appState.isSigningIn)
                .padding(.horizontal, 24)
                .padding(.bottom, 32)
            }
        }
    }
}
