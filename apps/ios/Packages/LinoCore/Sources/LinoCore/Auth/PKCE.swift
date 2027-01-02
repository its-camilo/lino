import Foundation

/// PKCE (RFC 7636) con método S256. Sin secretos de cliente: la app es pública.
public enum PKCE {
    /// Base64url sin relleno (RFC 4648 §5).
    public static func base64URL(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Verificador a partir de bytes dados. Con 32 bytes da 43 caracteres, el mínimo del RFC.
    public static func makeVerifier(randomBytes: Data) -> String {
        base64URL(randomBytes)
    }

    /// Token aleatorio de 32 bytes (verificador o `state`), generado con el RNG del sistema.
    public static func makeRandomToken() -> String {
        var generator = SystemRandomNumberGenerator()
        let bytes = Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) })
        return base64URL(bytes)
    }

    /// Desafío S256: base64url(SHA-256(ASCII(verificador))).
    public static func codeChallenge(forVerifier verifier: String) -> String {
        base64URL(SHA256Digest.digest(Data(verifier.utf8)))
    }
}
