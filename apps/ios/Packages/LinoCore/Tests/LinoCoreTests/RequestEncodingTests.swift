import Foundation
import XCTest
@testable import LinoCore

final class RequestEncodingTests: XCTestCase {
    func testCreateAccountSendsOnlySetFields() throws {
        var request = CreateAccountRequest(name: "Cajita demo", kind: .cajita, currency: "COP", idempotencyKey: "ios-acc-0001")
        request.annualRateEa = "0.105000"
        let object = try Fixture.object(of: request)

        XCTAssertEqual(object["kind"] as? String, "cajita")
        XCTAssertEqual(object["annualRateEa"] as? String, "0.105000")
        XCTAssertFalse(object.keys.contains("parentId"))
        XCTAssertFalse(object.keys.contains("cdt"))
    }

    func testUpdateAccountMovesToRootWithExplicitNull() throws {
        var request = UpdateAccountRequest(id: "c72633d8-76d7-4b2f-a880-bf3724be9d4f", idempotencyKey: "ios-acc-0002")
        request.parentId = .null
        request.name = "Nuevo nombre"
        let object = try Fixture.object(of: request)

        XCTAssertTrue(object["parentId"] is NSNull)
        XCTAssertEqual(object["name"] as? String, "Nuevo nombre")
        XCTAssertFalse(object.keys.contains("institution"))
        XCTAssertFalse(object.keys.contains("creditLimit"))
    }

    func testUpdateAccountSetsNullableValue() throws {
        var request = UpdateAccountRequest(id: "c72633d8-76d7-4b2f-a880-bf3724be9d4f", idempotencyKey: "ios-acc-0003")
        request.billingDay = .value(5)
        let object = try Fixture.object(of: request)

        XCTAssertEqual(object["billingDay"] as? Int, 5)
    }

    func testReorderSendsNullParentAsKey() throws {
        let request = ReorderAccountsRequest(parentId: nil, accountIds: ["a", "b"], idempotencyKey: "ios-order-0001")
        let object = try Fixture.object(of: request)

        XCTAssertTrue(object.keys.contains("parentId"))
        XCTAssertTrue(object["parentId"] is NSNull)
        XCTAssertEqual(object["accountIds"] as? [String], ["a", "b"])
    }

    func testCreateTransactionOmitsOptionalFields() throws {
        let request = CreateTransactionRequest(
            idempotencyKey: "ios-tx-0001",
            type: .valuationAdjustment,
            amount: "-120000",
            currency: "COP",
            occurredAt: "2026-12-30T15:00:00.000Z"
        )
        let object = try Fixture.object(of: request)

        XCTAssertEqual(object["type"] as? String, "valuation_adjustment")
        XCTAssertEqual(object["amount"] as? String, "-120000")
        XCTAssertFalse(object.keys.contains("fxRateToNative"))
        XCTAssertFalse(object.keys.contains("supportUrl"))
    }
}

final class JSONValueTests: XCTestCase {
    func testRoundTripKeepsTypes() throws {
        let value: JSONValue = .object(["n": .number(2), "s": .string("x"), "b": .bool(false), "z": .null])
        let data = try JSONEncoder().encode(value)
        XCTAssertEqual(try JSONDecoder().decode(JSONValue.self, from: data), value)
    }

    func testTrueIsBoolNotNumber() throws {
        let value = try JSONDecoder().decode(JSONValue.self, from: Data("true".utf8))
        XCTAssertEqual(value, .bool(true))
    }
}
