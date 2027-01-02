import LinoCore
import SwiftUI

/// Asistente en una hoja: hilos recientes, conversación con respuesta en vivo y caja de envío.
struct AsistenteView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var chat: AsistenteChat?
    @State private var draft = ""

    var body: some View {
        NavigationStack {
            Group {
                if let chat {
                    conversation(chat)
                } else {
                    ProgressView()
                }
            }
            .background(palette.bgBase.ignoresSafeArea())
            .navigationTitle(chat?.activeThread?.title ?? "Asistente")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        ForEach(chat?.threads ?? []) { thread in
                            Button(thread.title) {
                                Task { await chat?.open(thread) }
                            }
                        }
                    } label: {
                        Label("Hilos recientes", systemImage: "list.bullet")
                    }
                    .disabled(chat?.threads.isEmpty ?? true)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Task { await chat?.startNewThread() }
                    } label: {
                        Image(systemName: "square.and.pencil")
                    }
                    .disabled(chat == nil || chat?.isSending == true)
                    .accessibilityLabel("Nuevo hilo")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Listo") { dismiss() }
                }
            }
            .task {
                guard chat == nil else { return }
                let model = AsistenteChat(api: appState.api)
                chat = model
                await model.loadThreads()
            }
        }
    }

    // MARK: - Conversación

    private func conversation(_ chat: AsistenteChat) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 12) {
                    if chat.bubbles.isEmpty {
                        ContentUnavailableView {
                            Label("Pregunta lo que necesites", systemImage: "sparkles")
                        } description: {
                            Text("Consulta tus cuentas, movimientos o pendientes.")
                        }
                        .padding(.top, 60)
                    }

                    ForEach(chat.bubbles) { bubble in
                        bubbleView(bubble)
                            .id(bubble.id)
                    }

                    if let errorMessage = chat.errorMessage {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(palette.statusNegative)
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(.horizontal)
                .padding(.vertical, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: chat.bubbles.last) { _, last in
                if let last {
                    proxy.scrollTo(last.id, anchor: .bottom)
                }
            }
            .safeAreaInset(edge: .bottom) {
                composer(chat)
            }
        }
    }

    private func bubbleView(_ bubble: ChatBubble) -> some View {
        let isUser = bubble.role == .user
        return HStack {
            if isUser {
                Spacer(minLength: 48)
            }

            HStack(alignment: .bottom, spacing: 8) {
                if bubble.text.isEmpty {
                    ProgressView()
                } else {
                    Text(bubble.text)
                        .textSelection(.enabled)
                }
                if bubble.isStreaming && !bubble.text.isEmpty {
                    ProgressView()
                        .controlSize(.small)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .foregroundStyle(isUser ? palette.textoSobreAcento : palette.textPrimary)
            .background(
                isUser ? palette.accent : palette.bgSurface,
                in: RoundedRectangle(cornerRadius: 20, style: .continuous)
            )

            if !isUser {
                Spacer(minLength: 48)
            }
        }
    }

    private func composer(_ chat: AsistenteChat) -> some View {
        let canSend = !chat.isSending && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(spacing: 8) {
            if chat.proposalNotice {
                Label("La respuesta propuso cambios. Revísalos en Perfil → Pendientes.", systemImage: "tray.full")
                    .font(.footnote)
                    .foregroundStyle(palette.textPrimary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .glassEffect(.regular, in: .capsule)
            }

            HStack(alignment: .bottom, spacing: 10) {
                TextField("Escribe tu pregunta", text: $draft, axis: .vertical)
                    .lineLimit(1...5)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .glassEffect(.regular, in: .capsule)

                Button {
                    submit(chat)
                } label: {
                    Image(systemName: "arrow.up")
                        .font(.headline)
                        .frame(width: 22, height: 22)
                }
                .buttonStyle(.glassProminent)
                .buttonBorderShape(.circle)
                .tint(palette.accent)
                .disabled(!canSend)
                .accessibilityLabel("Enviar")
            }
        }
        .padding(.horizontal)
        .padding(.bottom, 8)
    }

    /// La caja se limpia solo si el envío termina bien. Si falla, el texto queda para reintentar.
    private func submit(_ chat: AsistenteChat) {
        let text = draft
        Task {
            if await chat.send(text) {
                draft = ""
            }
        }
    }
}

/// Un mensaje en pantalla. El texto del asistente llega por partes mientras `isStreaming` es true.
struct ChatBubble: Identifiable, Equatable {
    let id: String
    let role: AssistantRole
    var text: String
    var isStreaming: Bool
}

/// Estado del chat: hilos, mensajes y envío con streaming SSE.
@MainActor
@Observable
final class AsistenteChat {
    private let api: LinoAPIClient

    private(set) var threads: [AssistantThread] = []
    private(set) var activeThread: AssistantThread?
    private(set) var bubbles: [ChatBubble] = []
    private(set) var isSending = false
    private(set) var errorMessage: String?
    /// true si la última respuesta trae propuestas que esperan confirmación.
    private(set) var proposalNotice = false

    init(api: LinoAPIClient) {
        self.api = api
    }

    func loadThreads() async {
        do {
            threads = try await api.fetchAssistantThreads()
            errorMessage = nil
            if activeThread == nil, let first = threads.first {
                await open(first)
            }
        } catch is CancellationError {
            return
        } catch {
            errorMessage = AppState.message(for: error)
        }
    }

    /// Abre un hilo y carga sus mensajes. Si mientras carga se abre otro hilo, este resultado se descarta.
    func open(_ thread: AssistantThread) async {
        activeThread = thread
        bubbles = []
        proposalNotice = false
        errorMessage = nil
        do {
            let detail = try await api.fetchAssistantThread(id: thread.id)
            guard activeThread?.id == thread.id else { return }
            bubbles = detail.messages.map { message in
                ChatBubble(id: message.id, role: message.role, text: message.content, isStreaming: false)
            }
        } catch is CancellationError {
            return
        } catch {
            guard activeThread?.id == thread.id else { return }
            errorMessage = AppState.message(for: error)
        }
    }

    func startNewThread() async {
        do {
            let thread = try await api.createAssistantThread()
            threads.insert(thread, at: 0)
            activeThread = thread
            bubbles = []
            proposalNotice = false
            errorMessage = nil
        } catch is CancellationError {
            return
        } catch {
            errorMessage = AppState.message(for: error)
        }
    }

    /// Envía un mensaje y muestra la respuesta mientras llega. Devuelve true si el envío terminó bien.
    func send(_ text: String) async -> Bool {
        let content = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !content.isEmpty, !isSending else { return false }

        isSending = true
        errorMessage = nil
        proposalNotice = false
        defer { isSending = false }

        if activeThread == nil {
            await startNewThread()
        }
        guard let thread = activeThread else { return false }

        let replyId = UUID().uuidString
        bubbles.append(ChatBubble(id: UUID().uuidString, role: .user, text: content, isStreaming: false))
        bubbles.append(ChatBubble(id: replyId, role: .assistant, text: "", isStreaming: true))

        do {
            let reply = try await api.sendAssistantMessage(threadId: thread.id, content: content) { [weak self] delta in
                Task { @MainActor in
                    self?.appendDelta(delta, to: replyId)
                }
            }
            finishReply(replyId, text: reply.content)
            proposalNotice = reply.toolCalls?.contains { $0.status == .pendingConfirmation } ?? false
            return true
        } catch {
            bubbles.removeAll { $0.id == replyId }
            errorMessage = AppState.message(for: error)
            return false
        }
    }

    private func appendDelta(_ delta: String, to id: String) {
        guard let index = bubbles.firstIndex(where: { $0.id == id && $0.isStreaming }) else { return }
        bubbles[index].text += delta
    }

    /// El texto final del servidor reemplaza lo acumulado. Un fragmento que llegue tarde no lo altera.
    private func finishReply(_ id: String, text: String) {
        guard let index = bubbles.firstIndex(where: { $0.id == id }) else { return }
        bubbles[index].text = text
        bubbles[index].isStreaming = false
    }
}
