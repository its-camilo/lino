import AuthenticationServices
import Foundation
import LinoCore
import UIKit

/// Par de tokens que entrega el endpoint de token.
struct TokenPair: Equatable, Sendable {
    let accessToken: String
    let refreshToken: String
}

enum OAuthFlowError: Error, Equatable, Sendable, LocalizedError {
    /// La persona cerró la hoja de Google. No es un error que mostrar.
    case cancelled
    /// El código o el refresh token ya no sirven. Hay que iniciar sesión de nuevo.
    case invalidGrant
    /// Respuesta inesperada o error del servidor.
    case failed

    var errorDescription: String? {
        switch self {
        case .cancelled: nil
        case .invalidGrant: "Tu sesión ya no es válida. Inicia sesión de nuevo."
        case .failed: "No pudimos completar el inicio de sesión. Intenta de nuevo."
        }
    }
}

/// Flujo OAuth 2.1 con PKCE contra Lino. La hoja de Google corre en ASWebAuthenticationSession.
@MainActor
final class OAuthSession: NSObject, ASWebAuthenticationPresentationContextProviding {
    /// Se guarda mientras la hoja está abierta. Si se libera, el sistema la cierra.
    private var activeSession: ASWebAuthenticationSession?

    /// Abre la hoja de Google, valida el retorno e intercambia el código por tokens.
    func signIn() async throws -> TokenPair {
        defer { activeSession = nil }
        let request = try AuthorizationRequest.make(origin: LinoServer.origin)
        let callbackURL = try await authenticate(url: request.url)
        let code = try AuthorizationCallback.parse(callbackURL, expectedState: request.state)
        return try await Self.exchange(code: code, verifier: request.codeVerifier)
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return scene?.windows.first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }

    private func authenticate(url: URL) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(
                url: url,
                callbackURLScheme: AuthorizationRequest.callbackScheme
            ) { callbackURL, error in
                if let callbackURL {
                    continuation.resume(returning: callbackURL)
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    continuation.resume(throwing: OAuthFlowError.cancelled)
                } else {
                    continuation.resume(throwing: OAuthFlowError.failed)
                }
            }
            session.presentationContextProvider = self
            activeSession = session
            session.start()
        }
    }

    // Llamadas al endpoint de token y de revocación. No tocan estado de la UI, así que no necesitan el hilo principal.

    nonisolated static func exchange(code: String, verifier: String) async throws -> TokenPair {
        try await postToken([
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": AuthorizationRequest.redirectURI,
            "code_verifier": verifier,
            "client_id": AuthorizationRequest.clientID,
        ])
    }

    /// Rota el refresh token. El par anterior queda revocado en el servidor.
    nonisolated static func refresh(refreshToken: String) async throws -> TokenPair {
        try await postToken([
            "grant_type": "refresh_token",
            "refresh_token": refreshToken,
            "client_id": AuthorizationRequest.clientID,
        ])
    }

    /// Revoca el grant del refresh token (RFC 7009).
    nonisolated static func revoke(refreshToken: String) async throws {
        let (_, status) = try await postForm("/api/oauth/revoke", ["token": refreshToken])
        guard (200..<300).contains(status) else { throw OAuthFlowError.failed }
    }

    private nonisolated static func postToken(_ fields: [String: String]) async throws -> TokenPair {
        let (data, status) = try await postForm("/api/oauth/token", fields)
        switch status {
        case 200..<300:
            guard let body = try? JSONDecoder().decode(TokenResponse.self, from: data) else {
                throw OAuthFlowError.failed
            }
            return TokenPair(accessToken: body.accessToken, refreshToken: body.refreshToken)
        case 400, 401:
            let error = try? JSONDecoder().decode(OAuthErrorBody.self, from: data)
            throw error?.error == "invalid_grant" ? OAuthFlowError.invalidGrant : OAuthFlowError.failed
        default:
            throw OAuthFlowError.failed
        }
    }

    private nonisolated static func postForm(_ path: String, _ fields: [String: String]) async throws -> (Data, Int) {
        var request = URLRequest(url: LinoServer.origin.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = Data(FormEncoding.encode(fields).utf8)

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw OAuthFlowError.failed }
        return (data, http.statusCode)
    }
}

private struct TokenResponse: Decodable, Sendable {
    let accessToken: String
    let refreshToken: String

    enum CodingKeys: String, CodingKey {
        case accessToken = "access_token"
        case refreshToken = "refresh_token"
    }
}

private struct OAuthErrorBody: Decodable, Sendable {
    let error: String
}

/// application/x-www-form-urlencoded (RFC 6749 §4.1.3). Codifica todo salvo letras, dígitos y `-._~`.
private enum FormEncoding {
    static func encode(_ fields: [String: String]) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return fields
            .sorted { $0.key < $1.key }
            .map { "\(escape($0.key, allowed))=\(escape($0.value, allowed))" }
            .joined(separator: "&")
    }

    private static func escape(_ text: String, _ allowed: CharacterSet) -> String {
        text.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }
}
