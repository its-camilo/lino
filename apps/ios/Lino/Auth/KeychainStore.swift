import Foundation
import Security

/// Tokens OAuth en el Keychain del dispositivo. No van en UserDefaults ni en archivos.
struct KeychainStore: Sendable {
    enum Item: String, Sendable {
        case accessToken = "access_token"
        case refreshToken = "refresh_token"
    }

    enum KeychainError: Error, Equatable, Sendable {
        case status(OSStatus)
    }

    private let service: String

    init(service: String = "com.itscamilo.lino") {
        self.service = service
    }

    /// Reemplaza el valor guardado. Sin acceso hasta el primer desbloqueo, y solo en este dispositivo.
    func save(_ value: String, for item: Item) throws {
        delete(item)
        var query = baseQuery(for: item)
        query[kSecValueData as String] = Data(value.utf8)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw KeychainError.status(status) }
    }

    func read(_ item: Item) -> String? {
        var query = baseQuery(for: item)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func delete(_ item: Item) {
        SecItemDelete(baseQuery(for: item) as CFDictionary)
    }

    /// Borra access y refresh token. Se usa al cerrar sesión y cuando el refresh ya no sirve.
    func clearTokens() {
        delete(.accessToken)
        delete(.refreshToken)
    }

    private func baseQuery(for item: Item) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: item.rawValue,
        ]
    }
}
