import LinoCore
import SwiftUI

/// Cuentas: activos en árbol y créditos. Cada sección tiene su propio orden manual.
struct CuentasView: View {
    @Environment(AppState.self) private var appState
    @Environment(\.linoPalette) private var palette

    @State private var response: AccountsResponse?
    @State private var assetRoots: [AccountTreeNode] = []
    @State private var orderable: [OrderableAccount] = []
    @State private var errorMessage: String?
    @State private var actionMessage: String?
    @State private var orderingAssets = false
    @State private var orderingCredits = false
    @State private var showsCreate = false
    @State private var selected: Account?

    private var hidesBalances: Bool {
        appState.settings?.hideBalances ?? false
    }

    var body: some View {
        Group {
            if let response {
                accountList(response)
            } else if let errorMessage {
                LoadErrorView(message: errorMessage) {
                    Task { await load() }
                }
            } else {
                ProgressView()
            }
        }
        .background(palette.bgBase.ignoresSafeArea())
        .navigationTitle("Cuentas")
        .task { await load() }
        .sheet(isPresented: $showsCreate) {
            CreateAccountSheet(nativeCurrency: response?.nativeCurrency ?? "COP") {
                Task { await load() }
            }
        }
        .sheet(item: $selected) { account in
            AccountDetailSheet(account: account, nativeCurrency: response?.nativeCurrency ?? "COP") {
                Task { await load() }
            }
        }
    }

    // MARK: - Lista

    private func accountList(_ response: AccountsResponse) -> some View {
        List {
            Section {
                LabeledContent("Patrimonio neto") {
                    amount(response.summary.netWorth, response.nativeCurrency)
                }
                LabeledContent("Activos") {
                    amount(response.summary.grossBalance, response.nativeCurrency)
                }
                LabeledContent("Deuda total") {
                    amount(response.summary.totalDebt, response.nativeCurrency)
                }
            }

            Section {
                Button {
                    showsCreate = true
                } label: {
                    Label("Nueva cuenta", systemImage: "plus.circle.fill")
                }
            }

            if let actionMessage {
                Section {
                    Text(actionMessage)
                        .foregroundStyle(palette.statusNegative)
                }
            }

            assetsSection(response)
            creditsSection(response)
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .refreshable { await load() }
    }

    private func assetsSection(_ response: AccountsResponse) -> some View {
        Section {
            if assetRoots.isEmpty {
                Text("Todavía no tienes cuentas de activos.")
                    .foregroundStyle(palette.textSecondary)
            }
            ForEach(assetRoots, id: \.account.id) { node in
                AssetNodeRow(
                    node: node,
                    currency: response.nativeCurrency,
                    hidesBalances: hidesBalances,
                    order: order(active: orderingAssets)
                ) { account in
                    selected = account
                }
            }
        } header: {
            sectionHeader("Activos", isOrdering: $orderingAssets)
        }
    }

    private func creditsSection(_ response: AccountsResponse) -> some View {
        let products = orderedCredits(response)
        let totals = response.credits.totals
        return Section {
            if products.isEmpty {
                Text("No tienes tarjetas ni préstamos.")
                    .foregroundStyle(palette.textSecondary)
            }
            ForEach(products) { product in
                CreditRow(
                    product: product,
                    currency: response.nativeCurrency,
                    hidesBalances: hidesBalances,
                    order: order(active: orderingCredits)
                ) {
                    selected = response.accounts.first { $0.id == product.id }
                }
            }
        } header: {
            sectionHeader("Créditos", isOrdering: $orderingCredits)
        } footer: {
            Text("Deuda \(money(totals.currentDebt, response.nativeCurrency)) de un cupo de \(money(totals.creditLimit, response.nativeCurrency)). Disponible: \(money(totals.available, response.nativeCurrency)).")
        }
    }

    private func sectionHeader(_ title: String, isOrdering: Binding<Bool>) -> some View {
        HStack {
            Text(title)
            Spacer()
            Button(isOrdering.wrappedValue ? "Listo" : "Ordenar") {
                isOrdering.wrappedValue.toggle()
            }
            .font(.subheadline.weight(.semibold))
            .textCase(nil)
        }
    }

    private func amount(_ value: String, _ currency: CurrencyCode) -> some View {
        Text(money(value, currency))
            .monospacedDigit()
    }

    private func money(_ value: String, _ currency: CurrencyCode) -> String {
        LinoFormat.money(value, currency: currency, hidden: hidesBalances)
    }

    /// Créditos en el orden manual del servidor (el de la lista plana de cuentas).
    private func orderedCredits(_ response: AccountsResponse) -> [CreditProduct] {
        let rank = Dictionary(uniqueKeysWithValues: response.accounts.enumerated().map { ($0.element.id, $0.offset) })
        return response.credits.products.sorted { (rank[$0.id] ?? Int.max) < (rank[$1.id] ?? Int.max) }
    }

    // MARK: - Orden

    /// Estado de orden para una sección. Los botones de subir y bajar llaman a reorderAccounts y recargan.
    private func order(active: Bool) -> AccountOrder {
        let levels = orderable
        return AccountOrder(
            isActive: active,
            canMove: { id, direction in canMoveInSection(levels, id: id, direction: direction) },
            move: { id, direction in Task { await self.moveAccount(id, direction) } }
        )
    }

    private func moveAccount(_ id: String, _ direction: MoveDirection) async {
        guard let plan = planSectionMove(orderable, id: id, direction: direction) else { return }
        do {
            try await appState.api.reorderAccounts(
                ReorderAccountsRequest(
                    parentId: plan.parentId,
                    accountIds: plan.accountIds,
                    idempotencyKey: UUID().uuidString
                )
            )
            actionMessage = nil
            await load()
        } catch {
            actionMessage = AppState.message(for: error)
        }
    }

    // MARK: - Carga

    private func load() async {
        do {
            let result = try await appState.api.fetchAccounts()
            let visible = try withoutCreditNodes(result.roots)
            response = result
            assetRoots = visible
            orderable = result.accounts
                .filter { $0.archivedAt == nil }
                .map { OrderableAccount(id: $0.id, parentId: $0.parentId, kind: $0.kind) }
            errorMessage = nil
        } catch is CancellationError {
            return
        } catch {
            let message = AppState.message(for: error)
            if response == nil {
                errorMessage = message
            } else {
                actionMessage = message
            }
        }
    }
}

// MARK: - Tipos de cuenta

extension AccountKind {
    var displayName: String {
        switch self {
        case .cash: "Efectivo"
        case .bank: "Cuenta bancaria"
        case .virtual: "Cuenta virtual"
        case .cajita: "Cajita"
        case .cdt: "CDT"
        case .broker: "Broker"
        case .portfolio: "Portafolio"
        case .crypto: "Cripto"
        case .creditCard: "Tarjeta de crédito"
        case .loan: "Préstamo"
        }
    }
}

// MARK: - Filas

/// Estado de orden de una sección: si muestra los botones y cómo mover una cuenta.
struct AccountOrder {
    let isActive: Bool
    let canMove: (String, MoveDirection) -> Bool
    let move: (String, MoveDirection) -> Void
}

/// Botones Subir y Bajar de una cuenta. Solo aparecen en modo orden.
struct OrderButtons: View {
    let id: String
    let name: String
    let order: AccountOrder

    var body: some View {
        HStack(spacing: 6) {
            Button {
                order.move(id, .up)
            } label: {
                Image(systemName: "chevron.up")
            }
            .disabled(!order.canMove(id, .up))
            .accessibilityLabel("Subir \(name)")

            Button {
                order.move(id, .down)
            } label: {
                Image(systemName: "chevron.down")
            }
            .disabled(!order.canMove(id, .down))
            .accessibilityLabel("Bajar \(name)")
        }
        .buttonStyle(.borderless)
    }
}

/// Nodo del árbol de activos. Los hijos se muestran dentro de un DisclosureGroup.
struct AssetNodeRow: View {
    let node: AccountTreeNode
    let currency: CurrencyCode
    let hidesBalances: Bool
    let order: AccountOrder
    let onSelect: (Account) -> Void

    @Environment(\.linoPalette) private var palette
    @State private var isExpanded = true

    init(
        node: AccountTreeNode,
        currency: CurrencyCode,
        hidesBalances: Bool,
        order: AccountOrder,
        onSelect: @escaping (Account) -> Void
    ) {
        self.node = node
        self.currency = currency
        self.hidesBalances = hidesBalances
        self.order = order
        self.onSelect = onSelect
    }

    var body: some View {
        if node.children.isEmpty {
            row
        } else {
            DisclosureGroup(isExpanded: $isExpanded) {
                ForEach(node.children, id: \.account.id) { child in
                    AssetNodeRow(
                        node: child,
                        currency: currency,
                        hidesBalances: hidesBalances,
                        order: order,
                        onSelect: onSelect
                    )
                }
            } label: {
                row
            }
        }
    }

    private var row: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(node.account.name)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.caption)
                        .foregroundStyle(palette.textSecondary)
                }
            }
            Spacer(minLength: 8)
            if order.isActive {
                OrderButtons(id: node.account.id, name: node.account.name, order: order)
            } else {
                Text(LinoFormat.money(node.subtreeBalanceNative, currency: currency, hidden: hidesBalances))
                    .monospacedDigit()
            }
        }
        .contextMenu {
            Button("Editar", systemImage: "pencil") {
                onSelect(node.account)
            }
        }
        .swipeActions {
            Button("Editar") {
                onSelect(node.account)
            }
            .tint(palette.accent)
        }
    }

    /// Tipo, institución, tasa y vencimiento. Las cajitas y los CDT muestran su tasa EA.
    private var detail: String {
        var parts = [node.account.kind.displayName]
        if let institution = node.account.institution {
            parts.append(institution)
        }
        if let rate = node.account.annualRateEa ?? node.account.cdt?.annualRateEa,
           let percent = LinoValues.percentText(fromFraction: rate) {
            parts.append("EA \(LinoFormat.percent(percent))")
        }
        if let cdt = node.account.cdt {
            parts.append("vence \(LinoFormat.dateOnly(cdt.maturityDate))")
            parts.append(Self.cdtStatusName(cdt.status))
        }
        return parts.joined(separator: " · ")
    }

    private static func cdtStatusName(_ status: CdtStatus) -> String {
        switch status {
        case .active: "Activo"
        case .matured: "Vencido"
        case .cancelled: "Cancelado"
        }
    }
}

/// Tarjeta o préstamo de la sección Créditos, con barra de uso del cupo cuando hay cupo.
struct CreditRow: View {
    let product: CreditProduct
    let currency: CurrencyCode
    let hidesBalances: Bool
    let order: AccountOrder
    let onSelect: () -> Void

    @Environment(\.linoPalette) private var palette

    init(
        product: CreditProduct,
        currency: CurrencyCode,
        hidesBalances: Bool,
        order: AccountOrder,
        onSelect: @escaping () -> Void
    ) {
        self.product = product
        self.currency = currency
        self.hidesBalances = hidesBalances
        self.order = order
        self.onSelect = onSelect
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(product.institution ?? product.name)
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(palette.textSecondary)
                }
                Spacer(minLength: 8)
                if order.isActive {
                    OrderButtons(id: product.id, name: product.name, order: order)
                } else {
                    Text(money(product.currentDebtNative))
                        .monospacedDigit()
                }
            }
            if let limit = product.creditLimitNative {
                usage(limit: limit)
            }
        }
        .contextMenu {
            Button("Editar", systemImage: "pencil") {
                onSelect()
            }
        }
        .swipeActions {
            Button("Editar") {
                onSelect()
            }
            .tint(palette.accent)
        }
    }

    private var subtitle: String {
        let kindText = product.cardType ?? product.kind.displayName
        return product.institution == nil ? kindText : "\(kindText) · \(product.name)"
    }

    @ViewBuilder
    private func usage(limit: String) -> some View {
        let ratio = usageRatio(limit)
        VStack(alignment: .leading, spacing: 4) {
            if let ratio {
                ProgressView(value: ratio, total: 1)
                    .tint(ratio > 0.8 ? palette.statusNegative : palette.accent)
                    .accessibilityLabel("Uso del cupo")
            }
            HStack {
                Text("Cupo \(money(limit))")
                Spacer()
                if let available = product.availableNative {
                    Text("Disponible \(money(available))")
                }
            }
            .font(.caption)
            .foregroundStyle(palette.textSecondary)
            .monospacedDigit()
        }
    }

    /// Deuda sobre cupo, entre 0 y 1. Decimal para no perder precisión antes de dividir.
    private func usageRatio(_ limit: String) -> Double? {
        guard let cap = LinoValues.decimal(limit), cap > 0,
              let debt = LinoValues.decimal(product.currentDebtNative) else { return nil }
        let ratio = NSDecimalNumber(decimal: debt / cap).doubleValue
        return min(max(ratio, 0), 1)
    }

    private func money(_ value: String) -> String {
        LinoFormat.money(value, currency: currency, hidden: hidesBalances)
    }
}
