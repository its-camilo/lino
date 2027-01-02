// Asistente con Gemini. Espejo de los DTO de hilos y mensajes en packages/contracts.

public struct AssistantThread: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let createdAt: String
    public let updatedAt: String
}

public enum AssistantRole: String, Codable, Equatable, Sendable {
    case user
    case assistant
}

/// Resultado de una herramienta. `ok` es lectura; las demás son resultados de escritura o error.
public enum AssistantToolStatus: String, Codable, Equatable, Sendable {
    case ok
    case applied
    case pendingConfirmation = "pending_confirmation"
    case rejected
    case error
}

public struct AssistantToolEvent: Codable, Equatable, Sendable {
    public let name: String
    public let status: AssistantToolStatus
    public let summary: String?
    public let proposalId: String?
}

public struct AssistantMessage: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let role: AssistantRole
    public let content: String
    public let toolCalls: [AssistantToolEvent]?
    public let createdAt: String
}

public struct AssistantThreadDetail: Codable, Equatable, Sendable {
    public let thread: AssistantThread
    public let messages: [AssistantMessage]
}

/// "renta" agrega las instrucciones de la declaración. Solo funciona con el módulo Renta activo.
public enum AssistantMode: String, Codable, Equatable, Sendable {
    case general
    case renta
}

public struct SendAssistantMessageRequest: Encodable, Equatable, Sendable {
    public let content: String
    public let mode: AssistantMode

    public init(content: String, mode: AssistantMode = .general) {
        self.content = content
        self.mode = mode
    }
}
