import XCTest
@testable import LinoCore

/// Nodo mínimo para probar la vista de activos sin JSON.
private struct TestNode: AssetViewNode {
    var kind: AccountKind
    var ownBalanceNative: String
    var subtreeBalanceNative: String
    var children: [TestNode]
}

final class SectionOrderTests: XCTestCase {
    /// Nivel de las raíces: activos y créditos mezclados, como los guarda el servidor.
    private let root: [OrderableAccount] = [
        OrderableAccount(id: "a1", parentId: nil, kind: .cash),
        OrderableAccount(id: "c1", parentId: nil, kind: .creditCard),
        OrderableAccount(id: "a2", parentId: nil, kind: .bank),
        OrderableAccount(id: "l1", parentId: nil, kind: .loan),
        OrderableAccount(id: "a3", parentId: nil, kind: .cajita),
        OrderableAccount(id: "x", parentId: "a2", kind: .cash),
    ]

    func testMoveUpSwapsOnlyWithinAssetSection() throws {
        let plan = try XCTUnwrap(planSectionMove(root, id: "a2", direction: .up))

        XCTAssertNil(plan.parentId)
        XCTAssertEqual(plan.accountIds, ["a2", "c1", "a1", "l1", "a3"])
    }

    func testMoveDownInCreditSectionKeepsAssetsInPlace() throws {
        let plan = try XCTUnwrap(planSectionMove(root, id: "c1", direction: .down))

        XCTAssertEqual(plan.accountIds, ["a1", "l1", "a2", "c1", "a3"])
    }

    func testNoPlanAtSectionEdges() {
        XCTAssertNil(planSectionMove(root, id: "a1", direction: .up))
        XCTAssertNil(planSectionMove(root, id: "a3", direction: .down))
        XCTAssertNil(planSectionMove(root, id: "c1", direction: .up))
        XCTAssertFalse(canMoveInSection(root, id: "a1", direction: .up))
        XCTAssertTrue(canMoveInSection(root, id: "a3", direction: .up))
    }

    func testUnknownAccountHasNoPlan() {
        XCTAssertNil(planSectionMove(root, id: "no-existe", direction: .up))
    }

    func testChildrenOfOtherParentsAreNotInTheLevel() throws {
        let plan = try XCTUnwrap(planSectionMove(root, id: "a3", direction: .up))
        XCTAssertFalse(plan.accountIds.contains("x"))
        XCTAssertEqual(plan.accountIds.count, 5)
    }

    func testAssetViewHoistsSubaccountsAndRecalculatesSubtree() throws {
        let tree = [
            TestNode(kind: .bank, ownBalanceNative: "1000000.0000", subtreeBalanceNative: "0.0000", children: [
                TestNode(kind: .cajita, ownBalanceNative: "200000.0000", subtreeBalanceNative: "200000.0000", children: []),
                TestNode(kind: .creditCard, ownBalanceNative: "-150000.0000", subtreeBalanceNative: "-100000.0000", children: [
                    TestNode(kind: .cash, ownBalanceNative: "50000.0000", subtreeBalanceNative: "50000.0000", children: []),
                ]),
            ]),
            TestNode(kind: .loan, ownBalanceNative: "-5000000.0000", subtreeBalanceNative: "-5000000.0000", children: []),
        ]

        let view = try withoutCreditNodes(tree)

        XCTAssertEqual(view.count, 1)
        XCTAssertEqual(view[0].subtreeBalanceNative, "1250000.0000")
        XCTAssertEqual(view[0].children.map(\.kind), [.cajita, .cash])
        XCTAssertEqual(view[0].children[1].ownBalanceNative, "50000.0000")
    }

    func testAssetViewLeavesInputUntouched() throws {
        let tree = [
            TestNode(kind: .bank, ownBalanceNative: "10.0000", subtreeBalanceNative: "10.0000", children: [
                TestNode(kind: .loan, ownBalanceNative: "-4.0000", subtreeBalanceNative: "-4.0000", children: []),
            ]),
        ]
        _ = try withoutCreditNodes(tree)

        XCTAssertEqual(tree[0].subtreeBalanceNative, "10.0000")
        XCTAssertEqual(tree[0].children.count, 1)
    }

    func testAssetViewRejectsInvalidBalance() {
        let tree = [TestNode(kind: .bank, ownBalanceNative: "abc", subtreeBalanceNative: "abc", children: [])]

        XCTAssertThrowsError(try withoutCreditNodes(tree)) { error in
            XCTAssertEqual(error as? DecimalTextError, .invalid("abc"))
        }
    }

    func testAssetViewOnRealAccountsTree() throws {
        let response = try Fixture.decode(AccountsResponse.self, from: "accounts")
        let view = try withoutCreditNodes(response.roots)

        XCTAssertEqual(view.map(\.account.name), ["Banco demo"])
        XCTAssertEqual(view[0].children.map(\.account.name), ["Cajita demo", "CDT demo", "Subcuenta demo"])
        XCTAssertEqual(view[0].subtreeBalanceNative, "2250000.0000")
        // La subcuenta conserva su padre real, el crédito, para que el reordenamiento siga funcionando.
        XCTAssertEqual(view[0].children[2].account.parentId, "6e611e01-728d-4cb3-be98-977b5d740e9d")
    }
}
