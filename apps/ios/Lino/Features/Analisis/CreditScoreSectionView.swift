import Charts
import LinoCore
import SwiftUI

/// Puntaje crediticio que la persona registra a mano. No es un reporte oficial de Datacrédito ni de TransUnion.
struct CreditScoreSectionView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette

    @State private var summary: CreditScoreSummary?
    @State private var errorMessage: String?
    @State private var actionMessage: String?
    @State private var showsNew = false
    @State private var editing: CreditScoreEntry?
    @State private var pendingDelete: CreditScoreEntry?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Puntaje crediticio")
                    .font(.headline)
                    .foregroundStyle(palette.textPrimary)
                Spacer()
                Button {
                    showsNew = true
                } label: {
                    Label("Agregar", systemImage: "plus")
                }
                .buttonStyle(.glass)
            }

            Text("Es orientativo y lo registras tú a mano. No es tu reporte oficial de Datacrédito ni de TransUnion.")
                .font(.footnote)
                .foregroundStyle(palette.textSecondary)

            if let actionMessage {
                Text(actionMessage)
                    .font(.footnote)
                    .foregroundStyle(palette.statusNegative)
            }

            if let summary {
                content(summary)
            } else if let errorMessage {
                LoadErrorView(message: errorMessage) {
                    Task { await load() }
                }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity)
            }
        }
        .surfaceCard(palette)
        .task { await load() }
        .sheet(isPresented: $showsNew) {
            CreditScoreFormSheet(entry: nil) {
                Task { await load() }
            }
        }
        .sheet(item: $editing) { entry in
            CreditScoreFormSheet(entry: entry) {
                Task { await load() }
            }
        }
        .confirmationDialog(
            "¿Borrar este registro?",
            isPresented: Binding(
                get: { pendingDelete != nil },
                set: { if !$0 { pendingDelete = nil } }
            ),
            titleVisibility: .visible,
            presenting: pendingDelete
        ) { entry in
            Button("Borrar", role: .destructive) {
                Task { await delete(entry) }
            }
            Button("Cancelar", role: .cancel) {}
        } message: { entry in
            Text("Se borra el puntaje \(entry.score) del \(LinoFormat.dateOnly(entry.recordedOn)).")
        }
    }

    // MARK: - Contenido

    @ViewBuilder
    private func content(_ summary: CreditScoreSummary) -> some View {
        if let current = summary.current {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text("\(current.score)")
                    .font(.system(size: 44, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(palette.textPrimary)
                if let change = summary.change {
                    Text(change > 0 ? "+\(change)" : "\(change)")
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(change > 0 ? palette.statusPositive : (change < 0 ? palette.statusNegative : palette.textSecondary))
                }
                Spacer()
                Text("Registrado el \(LinoFormat.dateOnly(current.recordedOn))")
                    .font(.caption)
                    .foregroundStyle(palette.textSecondary)
            }

            if summary.entries.count >= 2 {
                scoreChart(summary.entries)
            }

            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(summary.entries.reversed())) { entry in
                    historyRow(entry)
                    Divider()
                }
            }
        } else {
            Text("Todavía no tienes registros. Agrega el puntaje que ves en Bancolombia.")
                .font(.subheadline)
                .foregroundStyle(palette.textSecondary)
        }
    }

    private struct ScorePoint: Identifiable {
        let id: String
        let date: Date
        let score: Int
    }

    private func scoreChart(_ entries: [CreditScoreEntry]) -> some View {
        let points = entries.compactMap { entry -> ScorePoint? in
            guard let date = LinoValues.civilDate(entry.recordedOn) else { return nil }
            return ScorePoint(id: entry.id, date: date, score: entry.score)
        }
        return Chart(points) { point in
            LineMark(
                x: .value("Fecha", point.date),
                y: .value("Puntaje", point.score)
            )
            .interpolationMethod(.monotone)
            .foregroundStyle(palette.accent)

            PointMark(
                x: .value("Fecha", point.date),
                y: .value("Puntaje", point.score)
            )
            .foregroundStyle(palette.accent)
        }
        .chartYScale(domain: .automatic(includesZero: false))
        .chartYAxis { AxisMarks(position: .leading) }
        .frame(height: 150)
        .accessibilityLabel("Evolución del puntaje crediticio")
    }

    private func historyRow(_ entry: CreditScoreEntry) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(LinoFormat.dateOnly(entry.recordedOn))
                    .font(.subheadline)
                Text(entry.source)
                    .font(.caption)
                    .foregroundStyle(palette.textSecondary)
            }
            Spacer(minLength: 8)
            Text("\(entry.score)")
                .font(.headline)
                .monospacedDigit()
            Menu {
                Button("Editar", systemImage: "pencil") {
                    editing = entry
                }
                Button("Borrar", systemImage: "trash", role: .destructive) {
                    pendingDelete = entry
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .foregroundStyle(palette.textSecondary)
            }
            .accessibilityLabel("Opciones del registro del \(LinoFormat.dateOnly(entry.recordedOn))")
        }
        .padding(.vertical, 10)
    }

    // MARK: - Datos

    private func load() async {
        do {
            summary = try await appState.api.fetchCreditScores()
            errorMessage = nil
        } catch is CancellationError {
            return
        } catch {
            let message = AppState.message(for: error)
            if summary == nil {
                errorMessage = message
            } else {
                actionMessage = message
            }
        }
    }

    private func delete(_ entry: CreditScoreEntry) async {
        do {
            try await appState.api.deleteCreditScore(id: entry.id, idempotencyKey: UUID().uuidString)
            actionMessage = nil
            await load()
        } catch {
            actionMessage = AppState.message(for: error)
        }
    }
}

/// Alta o edición de un puntaje: valor, fecha y fuente o nota. Editar solo envía los campos que cambiaron.
private struct CreditScoreFormSheet: View {
    let entry: CreditScoreEntry?
    let onSaved: () -> Void

    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var scoreText: String
    @State private var date: Date
    @State private var source: String
    @State private var errorMessage: String?
    @State private var isSaving = false
    @State private var idempotencyKey = UUID().uuidString

    init(entry: CreditScoreEntry?, onSaved: @escaping () -> Void) {
        self.entry = entry
        self.onSaved = onSaved
        _scoreText = State(initialValue: entry.map { String($0.score) } ?? "")
        _date = State(initialValue: entry.flatMap { LinoValues.civilDate($0.recordedOn) } ?? Date())
        _source = State(initialValue: entry?.source ?? "Bancolombia")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Puntaje", text: $scoreText)
                        .keyboardType(.numberPad)
                    DatePicker("Fecha", selection: $date, in: ...Date(), displayedComponents: .date)
                    TextField("Fuente o nota", text: $source)
                } footer: {
                    Text("Usa el número entero que ves en la app de Bancolombia.")
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .foregroundStyle(palette.statusNegative)
                    }
                }
            }
            .navigationTitle(entry == nil ? "Nuevo puntaje" : "Editar puntaje")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") {
                        Task { await save() }
                    }
                    .disabled(isSaving)
                }
            }
        }
    }

    private func save() async {
        guard let score = Int(scoreText.trimmingCharacters(in: .whitespaces)), score >= 0 else {
            errorMessage = "Escribe un puntaje entero, sin decimales."
            return
        }
        let day = LinoValues.dayString(date)
        let trimmedSource = source.trimmingCharacters(in: .whitespaces)
        guard !trimmedSource.isEmpty else {
            errorMessage = "Indica la fuente del puntaje."
            return
        }

        isSaving = true
        defer { isSaving = false }
        do {
            if let entry {
                var request = UpdateCreditScoreRequest(idempotencyKey: idempotencyKey)
                var changed = false
                if score != entry.score {
                    request.score = score
                    changed = true
                }
                if day != entry.recordedOn {
                    request.recordedOn = day
                    changed = true
                }
                if trimmedSource != entry.source {
                    request.source = trimmedSource
                    changed = true
                }
                if changed {
                    _ = try await appState.api.updateCreditScore(id: entry.id, request)
                }
            } else {
                var request = CreateCreditScoreRequest(score: score, recordedOn: day, idempotencyKey: idempotencyKey)
                request.source = trimmedSource
                _ = try await appState.api.createCreditScore(request)
            }
            onSaved()
            dismiss()
        } catch {
            errorMessage = AppState.message(for: error)
        }
    }
}
