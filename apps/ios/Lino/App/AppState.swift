import Foundation
import LinoCore
import Observation

/// Estado global: sesión, ajustes y tema. Vive en el hilo principal.
@MainActor
@Observable
final class AppState {
    enum AuthState: Equatable, Sendable {
        case loading
        case unauthenticated
        case authenticated
    }

    private(set) var authState: AuthState = .loading
    /// Nil hasta cargar los ajustes con una sesión válida.
    private(set) var settings: UserSettings?
    /// Mensaje en español para la pantalla actual. Nil si no hay error.
    private(set) var errorMessage: String?
    private(set) var isSigningIn = false

    let api = LinoAPIClient()
    private let oauth = OAuthSession()
    private let keychain = KeychainStore()

    /// Tema del usuario. Sin ajustes cargados, usa claro.
    var palette: LinoPalette {
        LinoPalette.make(settings?.theme ?? .claro)
    }

    init() {
        Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: .linoSessionExpired) {
                self?.handleSessionExpired()
            }
        }
    }

    /// Al abrir la app. Con tokens guardados, carga los ajustes. Sin ellos, muestra el inicio de sesión.
    func bootstrap() async {
        guard keychain.read(.accessToken) != nil else {
            authState = .unauthenticated
            return
        }
        await loadSettings()
    }

    /// Inicio de sesión con Google. Guarda los tokens y carga los ajustes.
    func signIn() async {
        guard !isSigningIn else { return }
        isSigningIn = true
        errorMessage = nil
        defer { isSigningIn = false }

        do {
            let tokens = try await oauth.signIn()
            try keychain.save(tokens.accessToken, for: .accessToken)
            try keychain.save(tokens.refreshToken, for: .refreshToken)
            await loadSettings()
        } catch OAuthFlowError.cancelled {
            return
        } catch {
            errorMessage = Self.message(for: error)
        }
    }

    /// Revoca el grant en el servidor (si responde) y borra los tokens del dispositivo.
    func signOut() async {
        if let refreshToken = keychain.read(.refreshToken) {
            try? await OAuthSession.revoke(refreshToken: refreshToken)
        }
        keychain.clearTokens()
        settings = nil
        errorMessage = nil
        authState = .unauthenticated
    }

    /// Guarda una edición parcial de ajustes y toma la respuesta del servidor como estado nuevo.
    func updateSettings(_ request: UpdateUserSettingsRequest) async throws {
        settings = try await api.updateSettings(request)
    }

    /// Cambia "ocultar saldos" en el servidor. Los montos se ocultan en todas las pestañas.
    func toggleHideBalances() async {
        guard let current = settings else { return }
        var request = UpdateUserSettingsRequest(idempotencyKey: UUID().uuidString)
        request.hideBalances = !current.hideBalances
        do {
            try await updateSettings(request)
        } catch {
            errorMessage = Self.message(for: error)
        }
    }

    private func loadSettings() async {
        do {
            settings = try await api.fetchSettings()
            errorMessage = nil
            authState = .authenticated
        } catch {
            settings = nil
            errorMessage = Self.message(for: error)
            authState = .unauthenticated
        }
    }

    private func handleSessionExpired() {
        settings = nil
        errorMessage = LinoAPIError.sessionExpired.errorDescription
        authState = .unauthenticated
    }

    private static let genericMessage = "Algo salió mal. Intenta de nuevo."

    static func message(for error: Error) -> String {
        switch error {
        case let error as LinoAPIError: error.errorDescription ?? genericMessage
        case let error as OAuthFlowError: error.errorDescription ?? genericMessage
        case is AuthorizationError: OAuthFlowError.failed.errorDescription ?? genericMessage
        case is URLError: "Sin conexión. Revisa tu internet e intenta de nuevo."
        default: genericMessage
        }
    }
}
