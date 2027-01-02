import Foundation
import LinoCore

/// Dirección del sitio y de la API de Lino.
enum LinoServer {
    static let origin = URL(string: "https://lino-finanzas.vercel.app")!
}

extension Notification.Name {
    /// Se publica cuando no hay forma de renovar la sesión. La app vuelve a la pantalla de inicio.
    static let linoSessionExpired = Notification.Name("com.itscamilo.lino.sessionExpired")
}

enum LinoAPIError: Error, Equatable, Sendable, LocalizedError {
    /// No hay sesión o el refresh token ya no sirve.
    case sessionExpired
    /// El servidor rechazó el access token. Es interno: el cliente renueva antes de mostrarlo.
    case unauthorized
    /// Mensaje en español que devolvió el servidor, o uno genérico.
    case server(String)
    case invalidResponse

    var errorDescription: String? {
        switch self {
        case .sessionExpired: "Tu sesión venció. Inicia sesión de nuevo."
        case .unauthorized: "Tu sesión no es válida. Inicia sesión de nuevo."
        case .server(let message): message
        case .invalidResponse: "La respuesta del servidor no es válida."
        }
    }
}

/// Cliente de la API de Lino. Adjunta el access token y renueva la sesión una vez ante un 401.
/// Decodifica con los modelos de LinoCore. Los montos llegan como texto y no pasan por Double.
actor LinoAPIClient {
    private enum Method: String {
        case get = "GET"
        case post = "POST"
        case patch = "PATCH"
        case delete = "DELETE"
    }

    /// Para respuestas que la app no usa. Decodifica cualquier objeto JSON.
    private struct NoContent: Decodable, Sendable {}

    private struct IdempotencyBody: Encodable, Sendable {
        let idempotencyKey: String
    }

    private struct ThreadBody: Encodable, Sendable {
        let title: String?
    }

    private struct ServerErrorBody: Decodable, Sendable {
        let error: String
    }

    private struct AssistantDeltaEvent: Decodable, Sendable {
        let text: String
    }

    private struct AssistantDoneEvent: Decodable, Sendable {
        let message: AssistantMessage
    }

    private struct AssistantErrorEvent: Decodable, Sendable {
        let message: String
    }

    private let session: URLSession
    private let keychain: KeychainStore
    /// Renovación en curso. Las peticiones que llegan mientras tanto esperan esta misma tarea.
    private var refreshTask: Task<Void, Error>?

    init(session: URLSession = .shared, keychain: KeychainStore = KeychainStore()) {
        self.session = session
        self.keychain = keychain
    }

    // MARK: - Ajustes

    func fetchSettings() async throws -> UserSettings {
        try await call(.get, "/settings")
    }

    func updateSettings(_ request: UpdateUserSettingsRequest) async throws -> UserSettings {
        try await call(.patch, "/settings", body: encode(request))
    }

    // MARK: - Inicio

    func fetchOverview(period: PeriodKey) async throws -> OverviewResponse {
        try await call(.get, "/overview", query: [URLQueryItem(name: "period", value: period.rawValue)])
    }

    // MARK: - Cuentas

    func fetchAccounts() async throws -> AccountsResponse {
        try await call(.get, "/accounts")
    }

    func createAccount(_ request: CreateAccountRequest) async throws -> Account {
        try await call(.post, "/accounts", body: encode(request))
    }

    func updateAccount(_ request: UpdateAccountRequest) async throws -> Account {
        try await call(.patch, "/accounts/\(request.id)", body: encode(request))
    }

    /// Fija el orden de un nivel. La respuesta no se usa: la vista vuelve a pedir las cuentas.
    func reorderAccounts(_ request: ReorderAccountsRequest) async throws {
        let _: NoContent = try await call(.post, "/accounts/reorder", body: encode(request))
    }

    // MARK: - Movimientos

    func fetchTransactions(limit: Int = 30) async throws -> [Transaction] {
        try await call(.get, "/transactions", query: [URLQueryItem(name: "limit", value: String(limit))])
    }

    func createTransaction(_ request: CreateTransactionRequest) async throws -> Transaction {
        try await call(.post, "/transactions", body: encode(request))
    }

    // MARK: - Análisis

    func fetchAnalysis(period: PeriodKey) async throws -> AnalysisResponse {
        try await call(.get, "/analysis", query: [URLQueryItem(name: "period", value: period.rawValue)])
    }

    // MARK: - Puntaje crediticio

    func fetchCreditScores() async throws -> CreditScoreSummary {
        try await call(.get, "/credit-scores")
    }

    func createCreditScore(_ request: CreateCreditScoreRequest) async throws -> CreditScoreEntry {
        try await call(.post, "/credit-scores", body: encode(request))
    }

    func updateCreditScore(id: String, _ request: UpdateCreditScoreRequest) async throws -> CreditScoreEntry {
        try await call(.patch, "/credit-scores/\(id)", body: encode(request))
    }

    func deleteCreditScore(id: String, idempotencyKey: String) async throws {
        let body = IdempotencyBody(idempotencyKey: idempotencyKey)
        let _: NoContent = try await call(.delete, "/credit-scores/\(id)", body: encode(body))
    }

    // MARK: - Propuestas pendientes

    func fetchPendingWrites() async throws -> [PendingWrite] {
        try await call(.get, "/pending-writes", query: [URLQueryItem(name: "status", value: "pending")])
    }

    func approvePendingWrite(id: String) async throws -> ApprovePendingWriteResponse {
        try await call(.post, "/pending-writes/\(id)/approve")
    }

    func rejectPendingWrite(id: String) async throws -> PendingWrite {
        try await call(.post, "/pending-writes/\(id)/reject")
    }

    // MARK: - Integraciones (solo lectura)

    func fetchIntegrations() async throws -> [IntegrationStatus] {
        try await call(.get, "/integrations")
    }

    func syncIntegration(provider: IntegrationProvider) async throws -> IntegrationSyncResult {
        try await call(.post, "/integrations/\(provider.rawValue)/sync")
    }

    // MARK: - Asistente

    func fetchAssistantThreads() async throws -> [AssistantThread] {
        try await call(.get, "/assistant/threads")
    }

    func createAssistantThread(title: String? = nil) async throws -> AssistantThread {
        try await call(.post, "/assistant/threads", body: encode(ThreadBody(title: title)))
    }

    func fetchAssistantThread(id: String) async throws -> AssistantThreadDetail {
        try await call(.get, "/assistant/threads/\(id)")
    }

    /// Envía un mensaje y lee la respuesta SSE. `onDelta` recibe cada fragmento de texto a medida que llega.
    /// Devuelve el mensaje final que guardó el servidor. Si el stream termina sin `done`, lanza error.
    func sendAssistantMessage(
        threadId: String,
        content: String,
        mode: AssistantMode = .general,
        onDelta: (@Sendable (String) -> Void)? = nil
    ) async throws -> AssistantMessage {
        let body = try encode(SendAssistantMessageRequest(content: content, mode: mode))
        return try await withAccessToken { token in
            try await streamAssistantReply(threadId: threadId, body: body, token: token, onDelta: onDelta)
        }
    }

    // MARK: - Transporte

    private func call<Response: Decodable & Sendable>(
        _ method: Method,
        _ path: String,
        query: [URLQueryItem] = [],
        body: Data? = nil
    ) async throws -> Response {
        try await withAccessToken { (token: String) async throws -> Response in
            var request = try makeRequest(method, path, query: query, token: token)
            if let body {
                request.httpBody = body
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            let (data, response) = try await session.data(for: request)
            let http = try httpResponse(response)
            try throwIfFailed(http, data: data)
            return try decodeBody(Response.self, from: data)
        }
    }

    /// Ejecuta la operación con el access token guardado. Ante un 401 renueva una vez y reintenta.
    private func withAccessToken<T>(_ operation: (String) async throws -> T) async throws -> T {
        let token = try currentAccessToken()
        do {
            return try await operation(token)
        } catch LinoAPIError.unauthorized {
            try await refreshAfterRejection(of: token)
            let fresh = try currentAccessToken()
            do {
                return try await operation(fresh)
            } catch LinoAPIError.unauthorized {
                expireSession()
                throw LinoAPIError.sessionExpired
            }
        }
    }

    private func currentAccessToken() throws -> String {
        guard let token = keychain.read(.accessToken) else { throw LinoAPIError.sessionExpired }
        return token
    }

    /// Una sola renovación aunque varias peticiones reciban 401 al mismo tiempo.
    private func refreshAfterRejection(of rejected: String) async throws {
        if let refreshTask {
            try await refreshTask.value
            return
        }
        // Otra petición ya renovó el token mientras esta llegaba al 401.
        if let current = keychain.read(.accessToken), current != rejected { return }

        let task = Task { try await self.renewTokens() }
        refreshTask = task
        defer { refreshTask = nil }
        try await task.value
    }

    private func renewTokens() async throws {
        guard let refreshToken = keychain.read(.refreshToken) else {
            expireSession()
            throw LinoAPIError.sessionExpired
        }
        do {
            let pair = try await OAuthSession.refresh(refreshToken: refreshToken)
            try keychain.save(pair.accessToken, for: .accessToken)
            try keychain.save(pair.refreshToken, for: .refreshToken)
        } catch OAuthFlowError.invalidGrant {
            expireSession()
            throw LinoAPIError.sessionExpired
        }
    }

    private func expireSession() {
        keychain.clearTokens()
        NotificationCenter.default.post(name: .linoSessionExpired, object: nil)
    }

    private func makeRequest(_ method: Method, _ path: String, query: [URLQueryItem] = [], token: String) throws -> URLRequest {
        var components = URLComponents(url: LinoServer.origin, resolvingAgainstBaseURL: false)
        components.path = "/api" + path
        components.queryItems = query.isEmpty ? nil : query
        guard let url = components.url else { throw LinoAPIError.invalidResponse }

        var request = URLRequest(url: url)
        request.httpMethod = method.rawValue
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private func httpResponse(_ response: URLResponse) throws -> HTTPURLResponse {
        guard let http = response as? HTTPURLResponse else { throw LinoAPIError.invalidResponse }
        return http
    }

    private func throwIfFailed(_ http: HTTPURLResponse, data: Data) throws {
        if http.statusCode == 401 { throw LinoAPIError.unauthorized }
        guard (200..<300).contains(http.statusCode) else {
            throw LinoAPIError.server(serverMessage(data, status: http.statusCode))
        }
    }

    private func serverMessage(_ data: Data, status: Int) -> String {
        if let body = try? JSONDecoder().decode(ServerErrorBody.self, from: data), !body.error.isEmpty {
            return body.error
        }
        return "Error del servidor (\(status)). Intenta de nuevo."
    }

    private func encode<Input: Encodable>(_ input: Input) throws -> Data {
        try JSONEncoder().encode(input)
    }

    private func decodeBody<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw LinoAPIError.invalidResponse
        }
    }

    // MARK: - SSE del asistente

    private func streamAssistantReply(
        threadId: String,
        body: Data,
        token: String,
        onDelta: (@Sendable (String) -> Void)?
    ) async throws -> AssistantMessage {
        var request = try makeRequest(.post, "/assistant/threads/\(threadId)/messages", token: token)
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")

        let (bytes, response) = try await session.bytes(for: request)
        let http = try httpResponse(response)
        guard (200..<300).contains(http.statusCode) else {
            var data = Data()
            for try await byte in bytes { data.append(byte) }
            try throwIfFailed(http, data: data)
            throw LinoAPIError.server(serverMessage(data, status: http.statusCode))
        }

        var reply: AssistantMessage?

        // Un evento SSE: nombre y líneas data:. Se despacha al llegar la línea vacía.
        func dispatch(_ name: String, _ lines: [String]) throws {
            guard !lines.isEmpty else { return }
            let data = Data(lines.joined(separator: "\n").utf8)
            switch name {
            case "delta":
                onDelta?(try decodeBody(AssistantDeltaEvent.self, from: data).text)
            case "done":
                reply = try decodeBody(AssistantDoneEvent.self, from: data).message
            case "error":
                throw LinoAPIError.server(try decodeBody(AssistantErrorEvent.self, from: data).message)
            default:
                break // "tool" no cambia la respuesta de texto.
            }
        }

        var eventName = "message"
        var dataLines: [String] = []
        for try await line in bytes.lines {
            if line.isEmpty {
                try dispatch(eventName, dataLines)
                eventName = "message"
                dataLines = []
            } else if line.hasPrefix("event:") {
                eventName = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("data:") {
                var value = String(line.dropFirst(5))
                if value.hasPrefix(" ") { value.removeFirst() }
                dataLines.append(value)
            }
        }
        try dispatch(eventName, dataLines)

        guard let reply else { throw LinoAPIError.invalidResponse }
        return reply
    }
}
