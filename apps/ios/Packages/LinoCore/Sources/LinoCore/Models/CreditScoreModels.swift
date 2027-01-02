// Puntaje crediticio orientativo. Lo registra la persona a mano.

public struct CreditScoreEntry: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let score: Int
    public let recordedOn: String
    public let source: String
    public let createdAt: String
    public let updatedAt: String
}

/// Historial en orden cronológico. `current` es la entrada más reciente y `previous` la anterior.
public struct CreditScoreSummary: Codable, Equatable, Sendable {
    public let entries: [CreditScoreEntry]
    public let current: CreditScoreEntry?
    public let previous: CreditScoreEntry?
    public let change: Int?
}

public struct CreateCreditScoreRequest: Encodable, Equatable, Sendable {
    public let score: Int
    public let recordedOn: String
    public let idempotencyKey: String
    public var source: String?

    public init(score: Int, recordedOn: String, idempotencyKey: String) {
        self.score = score
        self.recordedOn = recordedOn
        self.idempotencyKey = idempotencyKey
    }
}

/// Edición de una entrada. Debe cambiar al menos un campo; los nil no se envían.
public struct UpdateCreditScoreRequest: Encodable, Equatable, Sendable {
    public let idempotencyKey: String
    public var score: Int?
    public var recordedOn: String?
    public var source: String?

    public init(idempotencyKey: String) {
        self.idempotencyKey = idempotencyKey
    }
}
