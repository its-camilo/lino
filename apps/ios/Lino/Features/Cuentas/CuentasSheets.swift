import LinoCore
import SwiftUI

/// Alta de cuenta. Los CDT no se crean aquí: necesitan capital, tasa y plazo, así que van por la web.
struct CreateAccountSheet: View {
    let nativeCurrency: CurrencyCode
    let onSaved: () -> Void

    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var kind: AccountKind = .cash
    @State private var currency: CurrencyCode
    @State private var institution = ""
    @State private var initialBalance = ""
    @State private var creditLimit = ""
    @State private var errorMessage: String?
    @State private var isSaving = false
    /// Una clave por formulario: reintentar el mismo envío no duplica la cuenta.
    @State private var idempotencyKey = UUID().uuidString

    private static let kinds: [AccountKind] = [
        .cash, .bank, .virtual, .cajita, .broker, .portfolio, .crypto, .creditCard, .loan,
    ]

    init(nativeCurrency: CurrencyCode, onSaved: @escaping () -> Void) {
        self.nativeCurrency = nativeCurrency
        self.onSaved = onSaved
        _currency = State(initialValue: nativeCurrency)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Cuenta") {
                    TextField("Nombre", text: $name)
                    Picker("Tipo", selection: $kind) {
                        ForEach(Self.kinds, id: \.self) { kind in
                            Text(kind.displayName).tag(kind)
                        }
                    }
                    Picker("Moneda", selection: $currency) {
                        ForEach(NativeCurrency.allCases, id: \.self) { code in
                            Text(code.rawValue).tag(code.rawValue)
                        }
                    }
                    TextField("Institución", text: $institution)
                }

                Section {
                    TextField(kind.isCredit ? "Deuda actual" : "Saldo inicial", text: $initialBalance)
                        .keyboardType(.decimalPad)
                    if kind.isCredit {
                        TextField("Cupo total", text: $creditLimit)
                            .keyboardType(.decimalPad)
                    }
                } footer: {
                    Text("Solo números. Usa coma para decimales y no pongas puntos de miles.")
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .foregroundStyle(palette.statusNegative)
                    }
                }
            }
            .navigationTitle("Nueva cuenta")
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
        let trimmedName = name.trimmingCharacters(in: .whitespaces)
        guard !trimmedName.isEmpty else {
            errorMessage = "Escribe un nombre para la cuenta."
            return
        }

        let balance: String?
        let limit: String?
        do {
            balance = try parseOptional(initialBalance, allowNegative: !kind.isCredit)
        } catch {
            errorMessage = "Revisa el saldo. Solo se aceptan números."
            return
        }
        do {
            limit = try parseOptional(creditLimit, allowNegative: false)
        } catch {
            errorMessage = "Revisa el cupo. Solo se aceptan números."
            return
        }

        var request = CreateAccountRequest(
            name: trimmedName,
            kind: kind,
            currency: currency,
            idempotencyKey: idempotencyKey
        )
        let trimmedInstitution = institution.trimmingCharacters(in: .whitespaces)
        request.institution = trimmedInstitution.isEmpty ? nil : trimmedInstitution

        if kind.isCredit {
            request.isLiability = true
            request.currentDebt = balance
            request.creditLimit = limit
        } else {
            request.ownBalance = balance
        }

        isSaving = true
        defer { isSaving = false }
        do {
            _ = try await appState.api.createAccount(request)
            onSaved()
            dismiss()
        } catch {
            errorMessage = AppState.message(for: error)
        }
    }

    /// Campo opcional. Vacío devuelve nil. Texto inválido lanza error.
    private func parseOptional(_ text: String, allowNegative: Bool) throws -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty { return nil }
        guard let value = LinoValues.amountInput(trimmed, allowNegative: allowNegative) else {
            throw InputError.invalid
        }
        return value
    }
}

/// Detalle de una cuenta: edición rápida de nombre, saldo y cupo, y un movimiento simple.
struct AccountDetailSheet: View {
    let account: Account
    let nativeCurrency: CurrencyCode
    let onChanged: () -> Void

    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var name: String
    @State private var balance: String
    @State private var creditLimit: String
    @State private var movementType: TransactionType = .expense
    @State private var amount = ""
    @State private var movementNote = ""
    @State private var fxRate = ""
    @State private var errorMessage: String?
    @State private var isSaving = false
    @State private var movementKey = UUID().uuidString

    /// Los CDT cambian por rendimiento y retención, así que su saldo no se edita a mano aquí.
    private var canEditBalance: Bool {
        account.kind != .cdt
    }

    /// Cuentas en otra moneda piden la tasa a la moneda nativa para registrar el movimiento.
    private var needsRate: Bool {
        account.currency != nativeCurrency
    }

    init(account: Account, nativeCurrency: CurrencyCode, onChanged: @escaping () -> Void) {
        self.account = account
        self.nativeCurrency = nativeCurrency
        self.onChanged = onChanged
        _name = State(initialValue: account.name)
        _balance = State(initialValue: account.kind.isCredit ? (account.currentDebt ?? "") : account.ownBalance)
        _creditLimit = State(initialValue: account.creditLimit ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Cuenta") {
                    TextField("Nombre", text: $name)
                    if canEditBalance {
                        TextField(account.kind.isCredit ? "Deuda actual" : "Saldo", text: $balance)
                            .keyboardType(.decimalPad)
                    }
                    if account.kind.isCredit {
                        TextField("Cupo total", text: $creditLimit)
                            .keyboardType(.decimalPad)
                    }
                } footer: {
                    Text(canEditBalance ? "Los cambios de saldo quedan registrados en la bitácora." : "El saldo de un CDT cambia con su rendimiento. Edítalo desde la web.")
                }

                Section("Registrar movimiento") {
                    Picker("Tipo", selection: $movementType) {
                        Text("Ingreso").tag(TransactionType.income)
                        Text("Gasto").tag(TransactionType.expense)
                    }
                    .pickerStyle(.segmented)
                    TextField("Monto", text: $amount)
                        .keyboardType(.decimalPad)
                    TextField("Descripción (opcional)", text: $movementNote)
                    if needsRate {
                        TextField("Tasa a \(nativeCurrency) por \(account.currency)", text: $fxRate)
                            .keyboardType(.decimalPad)
                    }
                    Button("Registrar movimiento") {
                        Task { await registerMovement() }
                    }
                    .disabled(isSaving || amount.isEmpty)
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .foregroundStyle(palette.statusNegative)
                    }
                }
            }
            .navigationTitle(account.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cerrar") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") {
                        Task { await saveEdits() }
                    }
                    .disabled(isSaving)
                }
            }
        }
    }

    /// Envía solo los campos que cambiaron. Si nada cambió, cierra sin llamar al servidor.
    private func saveEdits() async {
        let trimmedName = name.trimmingCharacters(in: .whitespaces)
        guard !trimmedName.isEmpty else {
            errorMessage = "El nombre no puede estar vacío."
            return
        }

        var request = UpdateAccountRequest(id: account.id, idempotencyKey: UUID().uuidString)
        var changed = false

        if trimmedName != account.name {
            request.name = trimmedName
            changed = true
        }

        if canEditBalance {
            let original = account.kind.isCredit ? account.currentDebt : account.ownBalance
            let trimmed = balance.trimmingCharacters(in: .whitespaces)
            guard let value = LinoValues.amountInput(trimmed, allowNegative: !account.kind.isCredit) else {
                errorMessage = "Revisa el saldo. Solo se aceptan números."
                return
            }
            if LinoValues.decimal(value) != LinoValues.decimal(original ?? "") {
                if account.kind.isCredit {
                    request.currentDebt = value
                } else {
                    request.ownBalance = value
                }
                changed = true
            }
        }

        if account.kind.isCredit {
            let trimmed = creditLimit.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty {
                if account.creditLimit != nil {
                    request.creditLimit = NullablePatch<String>.null
                    changed = true
                }
            } else {
                guard let value = LinoValues.amountInput(trimmed, allowNegative: false) else {
                    errorMessage = "Revisa el cupo. Solo se aceptan números."
                    return
                }
                if LinoValues.decimal(value) != LinoValues.decimal(account.creditLimit ?? "") {
                    request.creditLimit = NullablePatch<String>.value(value)
                    changed = true
                }
            }
        }

        guard changed else {
            dismiss()
            return
        }

        isSaving = true
        defer { isSaving = false }
        do {
            _ = try await appState.api.updateAccount(request)
            onChanged()
            dismiss()
        } catch {
            errorMessage = AppState.message(for: error)
        }
    }

    /// Ingreso a esta cuenta o gasto desde ella. La clave evita duplicar el movimiento si se reintenta.
    private func registerMovement() async {
        guard let value = LinoValues.amountInput(amount, allowNegative: false),
              (LinoValues.decimal(value) ?? 0) > 0 else {
            errorMessage = "El monto debe ser un número mayor que cero."
            return
        }

        var request = CreateTransactionRequest(
            idempotencyKey: movementKey,
            type: movementType,
            amount: value,
            currency: account.currency,
            occurredAt: LinoValues.nowInstant()
        )
        if movementType == .income {
            request.toAccountId = account.id
        } else {
            request.fromAccountId = account.id
        }
        let note = movementNote.trimmingCharacters(in: .whitespaces)
        request.description = note.isEmpty ? nil : note

        if needsRate {
            guard let rate = LinoValues.amountInput(fxRate, allowNegative: false),
                  (LinoValues.decimal(rate) ?? 0) > 0 else {
                errorMessage = "Indica una tasa mayor que cero para esta moneda."
                return
            }
            request.fxRateToNative = rate
        }

        isSaving = true
        defer { isSaving = false }
        do {
            _ = try await appState.api.createTransaction(request)
            onChanged()
            dismiss()
        } catch {
            errorMessage = AppState.message(for: error)
        }
    }
}

/// Error de lectura de un campo. Solo se usa dentro de esta hoja.
private enum InputError: Error {
    case invalid
}
