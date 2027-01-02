// Propuestas pendientes: escrituras que un cliente MCP o el asistente pidió y el usuario aprueba o rechaza.

public enum PendingWriteStatus: String, Codable, Equatable, Sendable {
    case pending
    case approved
    case rejected
}

public enum PendingWriteActorType: String, Codable, Equatable, Sendable {
    case mcpClient = "mcp_client"
    case geminiAssistant = "gemini_assistant"
}

public struct PendingWrite: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let actorType: PendingWriteActorType
    public let actorLabel: String
    public let toolName: String
    public let inputJson: [String: JSONValue]
    public let summary: String
    public let status: PendingWriteStatus
    public let auditLogId: String?
    public let createdAt: String
    public let decidedAt: String?
}

/// Respuesta de aprobar una propuesta. `result` es lo que devolvió la escritura al aplicarse.
public struct ApprovePendingWriteResponse: Codable, Equatable, Sendable {
    public let proposal: PendingWrite
    public let result: JSONValue
    public let replayed: Bool
    public let auditLogId: String
}
