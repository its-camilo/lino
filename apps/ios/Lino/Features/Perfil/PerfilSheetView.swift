import LinoCore
import SwiftUI

/// Perfil, en una hoja abierta desde la foto de la barra superior. Tres destinos: Pendientes, Ajustes e Integraciones.
struct PerfilSheetView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var destination: Destination = .pendientes
    @State private var showsSignOut = false

    // Pendientes
    @State private var pendingWrites: [PendingWrite]?
    @State private var pendingError: String?
    @State private var pendingDecision: PendingDecision?
    @State private var decidingId: String?

    // Ajustes
    @State private var settingsError: String?

    // Integraciones
    @State private var integrations: [IntegrationStatus]?
    @State private var integrationsError: String?
    @State private var integrationMessage: String?
    @State private var syncing: IntegrationProvider?

    enum Destination: String, CaseIterable, Identifiable, Sendable {
        case pendientes
        case ajustes
        case integraciones

        var id: String { rawValue }

        var title: String {
            switch self {
            case .pendientes: "Pendientes"
            case .ajustes: "Ajustes"
            case .integraciones: "Integraciones"
            }
        }
    }

    struct PendingDecision: Equatable {
        let write: PendingWrite
        let approves: Bool
    }

    private var settings: UserSettings? {
        appState.settings
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    profileHeader
                }

                Section {
                    destinationPicker
                }

                switch destination {
                case .pendientes:
                    pendientesSection
                case .ajustes:
                    ajustesSections
                case .integraciones:
                    integracionesSection
                }

                Section {
                    Button("Cerrar sesión", role: .destructive) {
                        showsSignOut = true
                    }
                }
            }
            .navigationTitle("Perfil")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Listo") { dismiss() }
                }
            }
            .task(id: destination) { await loadCurrentDestination() }
            .refreshable { await loadCurrentDestination() }
            .confirmationDialog(
                "¿Cerrar sesión en Lino?",
                isPresented: $showsSignOut,
                titleVisibility: .visible
            ) {
                Button("Cerrar sesión", role: .destructive) {
                    Task { await appState.signOut() }
                }
                Button("Cancelar", role: .cancel) {}
            } message: {
                Text("Tendrás que volver a entrar con Google.")
            }
            .confirmationDialog(
                "Revisa esta propuesta",
                isPresented: Binding(
                    get: { pendingDecision != nil },
                    set: { if !$0 { pendingDecision = nil } }
                ),
                titleVisibility: .visible,
                presenting: pendingDecision
            ) { decision in
                if decision.approves {
                    Button("Aprobar") {
                        Task { await decide(decision) }
                    }
                } else {
                    Button("Rechazar", role: .destructive) {
                        Task { await decide(decision) }
                    }
                }
                Button("Cancelar", role: .cancel) {}
            } message: { decision in
                Text(decision.write.summary)
            }
        }
    }

    // MARK: - Cabecera

    private var profileHeader: some View {
        HStack(spacing: 14) {
            avatar
                .frame(width: 60, height: 60)
                .clipShape(Circle())
            VStack(alignment: .leading, spacing: 4) {
                Text(settings?.displayName ?? "Tu nombre")
                    .font(.title3.bold())
                Text("Cuenta de Google")
                    .font(.subheadline)
                    .foregroundStyle(palette.textSecondary)
            }
        }
        .padding(.vertical, 4)
    }

    private var avatar: some View {
        AsyncImage(url: avatarURL) { phase in
            if let image = phase.image {
                image
                    .resizable()
                    .scaledToFill()
            } else {
                ZStack {
                    palette.accent
                    Text(initial)
                        .font(.title3.bold())
                        .foregroundStyle(palette.textoSobreAcento)
                }
            }
        }
    }

    private var avatarURL: URL? {
        guard let value = settings?.avatarUrl else { return nil }
        return URL(string: value)
    }

    private var initial: String {
        let name = settings?.displayName?.trimmingCharacters(in: .whitespaces) ?? ""
        return name.first.map { String($0).uppercased() } ?? "L"
    }

    private var destinationPicker: some View {
        Picker("Sección", selection: $destination) {
            ForEach(Destination.allCases) { option in
                Text(option.title).tag(option)
            }
        }
        .pickerStyle(.segmented)
        .listRowBackground(Color.clear)
    }

    private func loadCurrentDestination() async {
        switch destination {
        case .pendientes:
            await loadPending()
        case .ajustes:
            break
        case .integraciones:
            await loadIntegrations()
        }
    }

    // MARK: - Pendientes

    @ViewBuilder
    private var pendientesSection: some View {
        Section {
            if let pendingError {
                Text(pendingError)
                    .foregroundStyle(palette.statusNegative)
                Button("Reintentar") {
                    Task { await loadPending() }
                }
            }
            if let pendingWrites {
                if pendingWrites.isEmpty {
                    Text("No hay propuestas pendientes.")
                        .foregroundStyle(palette.textSecondary)
                }
                ForEach(pendingWrites) { write in
                    pendingRow(write)
                }
            } else if pendingError == nil {
                ProgressView()
                    .frame(maxWidth: .infinity)
            }
        } header: {
            Text("Pendientes")
        } footer: {
            Text("Las propuestas llegan desde el asistente o un cliente MCP. Nada cambia hasta que las apruebes.")
        }
    }

    private func pendingRow(_ write: PendingWrite) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(write.summary)
                .font(.body)
            Text("\(write.actorLabel) · \(LinoFormat.dateTime(write.createdAt))")
                .font(.caption)
                .foregroundStyle(palette.textSecondary)
            HStack(spacing: 10) {
                Button("Rechazar", role: .destructive) {
                    pendingDecision = PendingDecision(write: write, approves: false)
                }
                .buttonStyle(.bordered)

                Button("Aprobar") {
                    pendingDecision = PendingDecision(write: write, approves: true)
                }
                .buttonStyle(.borderedProminent)
                .tint(palette.accent)
            }
            .disabled(decidingId != nil)
        }
        .padding(.vertical, 4)
    }

    private func loadPending() async {
        do {
            pendingWrites = try await appState.api.fetchPendingWrites()
            pendingError = nil
        } catch is CancellationError {
            return
        } catch {
            pendingError = AppState.message(for: error)
        }
    }

    private func decide(_ decision: PendingDecision) async {
        decidingId = decision.write.id
        defer { decidingId = nil }
        do {
            if decision.approves {
                _ = try await appState.api.approvePendingWrite(id: decision.write.id)
            } else {
                _ = try await appState.api.rejectPendingWrite(id: decision.write.id)
            }
            await loadPending()
        } catch {
            pendingError = AppState.message(for: error)
        }
    }

    // MARK: - Ajustes

    @ViewBuilder
    private var ajustesSections: some View {
        if let settings {
            Section {
                ForEach(LinoThemeKind.allCases, id: \.self) { kind in
                    Button {
                        saveSettings { $0.theme = kind }
                    } label: {
                        HStack {
                            Text(Self.themeName(kind))
                                .foregroundStyle(palette.textPrimary)
                            Spacer()
                            if settings.theme == kind {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(palette.accent)
                            }
                        }
                    }
                }
            } header: {
                Text("Tema")
            }

            Section {
                Picker("Moneda nativa", selection: Binding(
                    get: { settings.nativeCurrency },
                    set: { value in saveSettings { $0.nativeCurrency = value } }
                )) {
                    ForEach(NativeCurrency.allCases, id: \.self) { code in
                        Text(Self.currencyName(code)).tag(code)
                    }
                }
            } header: {
                Text("Moneda")
            } footer: {
                Text("Con esta moneda se suman los totales de Inicio, Cuentas y Análisis.")
            }

            Section {
                Toggle("Ocultar saldos", isOn: Binding(
                    get: { settings.hideBalances },
                    set: { value in saveSettings { $0.hideBalances = value } }
                ))
                Toggle("Confirmar cambios de IA", isOn: Binding(
                    get: { settings.aiConfirmWrites },
                    set: { value in saveSettings { $0.aiConfirmWrites = value } }
                ))
            } header: {
                Text("Privacidad y asistente")
            } footer: {
                Text("Con la confirmación activa, el asistente propone cambios y tú los apruebas en Pendientes.")
            }

            if let settingsError {
                Section {
                    Text(settingsError)
                        .foregroundStyle(palette.statusNegative)
                }
            }
        } else {
            Section {
                ProgressView()
                    .frame(maxWidth: .infinity)
            }
        }
    }

    /// Cambio de ajustes con clave de idempotencia. AppState toma la respuesta y el tema se aplica en vivo.
    private func saveSettings(_ change: (inout UpdateUserSettingsRequest) -> Void) {
        var request = UpdateUserSettingsRequest(idempotencyKey: UUID().uuidString)
        change(&request)
        settingsError = nil
        Task {
            do {
                try await appState.updateSettings(request)
            } catch {
                settingsError = AppState.message(for: error)
            }
        }
    }

    private static func themeName(_ kind: LinoThemeKind) -> String {
        switch kind {
        case .claro: "Claro"
        case .oscuro: "Oscuro · Noche y canela"
        case .buckme: "BuckMe"
        }
    }

    private static func currencyName(_ code: NativeCurrency) -> String {
        switch code {
        case .cop: "COP · peso colombiano"
        case .usd: "USD · dólar estadounidense"
        }
    }

    // MARK: - Integraciones

    @ViewBuilder
    private var integracionesSection: some View {
        Section {
            if let integrationsError {
                Text(integrationsError)
                    .foregroundStyle(palette.statusNegative)
                Button("Reintentar") {
                    Task { await loadIntegrations() }
                }
            }
            if let integrations {
                ForEach(integrations, id: \.provider) { status in
                    integrationRow(status)
                }
            } else if integrationsError == nil {
                ProgressView()
                    .frame(maxWidth: .infinity)
            }
        } header: {
            Text("Integraciones")
        } footer: {
            Text("Son de solo lectura. Lino no mueve dinero.")
        }

        if let integrationMessage {
            Section {
                Text(integrationMessage)
                    .foregroundStyle(palette.textSecondary)
            }
        }
    }

    private func integrationRow(_ status: IntegrationStatus) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(Self.providerName(status.provider))
                    .font(.headline)
                Spacer()
                Text(Self.healthText(status))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(healthColor(status))
            }

            Text(syncLine(status))
                .font(.caption)
                .foregroundStyle(palette.textSecondary)

            if let lastError = status.lastError {
                Text(lastError)
                    .font(.caption)
                    .foregroundStyle(palette.statusNegative)
            }
            if status.expiresSoon {
                Text("El token vence pronto. Renuévalo en el proveedor.")
                    .font(.caption)
                    .foregroundStyle(palette.statusNegative)
            }

            Button {
                Task { await sync(status.provider) }
            } label: {
                if syncing == status.provider {
                    ProgressView()
                } else {
                    Label("Sincronizar", systemImage: "arrow.triangle.2.circlepath")
                }
            }
            .buttonStyle(.bordered)
            .disabled(!status.configured || syncing != nil)
        }
        .padding(.vertical, 4)
    }

    private func syncLine(_ status: IntegrationStatus) -> String {
        var parts: [String] = []
        if let hint = status.keyHint {
            parts.append("Clave \(hint)")
        }
        if let last = status.lastSyncAt {
            parts.append("Última sincronización: \(LinoFormat.dateTime(last))")
        } else {
            parts.append("Aún no se ha sincronizado")
        }
        return parts.joined(separator: " · ")
    }

    private func healthColor(_ status: IntegrationStatus) -> Color {
        switch status.status {
        case .ok: palette.statusPositive
        case .error: palette.statusNegative
        case nil: palette.textSecondary
        }
    }

    private static func healthText(_ status: IntegrationStatus) -> String {
        if !status.configured { return "Sin configurar" }
        switch status.status {
        case .ok: return "Conectada"
        case .error: return "Con error"
        case nil: return "Sin sincronizar"
        }
    }

    private static func providerName(_ provider: IntegrationProvider) -> String {
        switch provider {
        case .binance: "Binance"
        case .ibkr: "IBKR"
        }
    }

    private func loadIntegrations() async {
        do {
            integrations = try await appState.api.fetchIntegrations()
            integrationsError = nil
        } catch is CancellationError {
            return
        } catch {
            integrationsError = AppState.message(for: error)
        }
    }

    private func sync(_ provider: IntegrationProvider) async {
        syncing = provider
        defer { syncing = nil }
        do {
            let result = try await appState.api.syncIntegration(provider: provider)
            integrationMessage = "\(Self.providerName(provider)): \(result.accounts) cuentas y \(result.holdings) posiciones sincronizadas."
            await loadIntegrations()
        } catch {
            integrationMessage = AppState.message(for: error)
        }
    }
}
