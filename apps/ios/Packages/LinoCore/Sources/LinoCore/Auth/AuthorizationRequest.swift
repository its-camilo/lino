import Foundation

/// Errores del flujo de autorización.
public enum AuthorizationError: Error, Equatable, Sendable {
    /// El origen no es HTTPS o no se puede armar la URL.
    case invalidOrigin
    /// La URL de retorno no es el redirect de la app.
    case invalidCallback
    /// El `state` de la respuesta no coincide con el enviado. Puede ser un ataque; no se usa el código.
    case stateMismatch
    /// El servidor devolvió un error de OAuth, p. ej. "access_denied".
    case denied(String)
    case missingCode
}

/// Solicitud de autorización de la app iOS: la URL para ASWebAuthenticationSession y los secretos de la sesión.
public struct AuthorizationRequest: Equatable, Sendable {
    public static let clientID = "lino-ios"
    public static let callbackScheme = "com.itscamilo.lino"
    public static let redirectURI = "com.itscamilo.lino:/callback"
    public static let scope = "lino:read lino:write"

    public let url: URL
    public let state: String
    /// Se guarda en memoria durante el flujo y se envía al endpoint de token.
    public let codeVerifier: String

    /// `origin` es la raíz del sitio, p. ej. https://lino.vercel.app. El endpoint es `/oauth/authorize`.
    public init(origin: URL, state: String, codeVerifier: String) throws {
        guard origin.scheme == "https",
              var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)
        else { throw AuthorizationError.invalidOrigin }

        components.path = "/oauth/authorize"
        components.queryItems = [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: Self.clientID),
            URLQueryItem(name: "redirect_uri", value: Self.redirectURI),
            URLQueryItem(name: "scope", value: Self.scope),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge", value: PKCE.codeChallenge(forVerifier: codeVerifier)),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
        ]
        guard let url = components.url else { throw AuthorizationError.invalidOrigin }

        self.url = url
        self.state = state
        self.codeVerifier = codeVerifier
    }

    /// Solicitud nueva con `state` y verificador aleatorios.
    public static func make(origin: URL) throws -> AuthorizationRequest {
        try AuthorizationRequest(origin: origin, state: PKCE.makeRandomToken(), codeVerifier: PKCE.makeRandomToken())
    }
}

/// Lee la URL de retorno de ASWebAuthenticationSession.
public enum AuthorizationCallback {
    /// Devuelve el código de autorización. Valida esquema, ruta, `state` y la ausencia de `error`.
    public static func parse(_ url: URL, expectedState: String) throws -> String {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme == AuthorizationRequest.callbackScheme,
              components.path == "/callback"
        else { throw AuthorizationError.invalidCallback }

        func value(_ name: String) -> String? {
            components.queryItems?.first { $0.name == name }?.value
        }

        // El state va primero: un error sin state válido no se informa como error de esta sesión.
        guard value("state") == expectedState else { throw AuthorizationError.stateMismatch }
        if let error = value("error") { throw AuthorizationError.denied(error) }
        guard let code = value("code"), !code.isEmpty else { throw AuthorizationError.missingCode }
        return code
    }
}
