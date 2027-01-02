import Foundation
import XCTest
@testable import LinoCore

final class OverviewDecodingTests: XCTestCase {
    func testDecodesOverviewResponse() throws {
        let response = try Fixture.decode(OverviewResponse.self, from: "overview")

        XCTAssertEqual(response.period.key, .oneMonth)
        XCTAssertEqual(response.period.start, "2026-12-01")
        XCTAssertEqual(response.nativeCurrency, "COP")
        XCTAssertEqual(response.current.netWorth, "-2900000.0000")
        XCTAssertEqual(response.current.buyingPower, "3100000.0000")
        XCTAssertEqual(response.series.count, 2)
        XCTAssertEqual(response.series[1].grossBalance, "2250000.0000")
        XCTAssertEqual(response.variation?.percentChange, "-1.69")
        XCTAssertEqual(response.forecast?.trend, .estable)
        XCTAssertEqual(response.forecast?.yieldGrowth?.gain, "1750.0000")
        XCTAssertEqual(response.trm?.rate, "3950.50")
    }

    func testDecodesNullOptionalBlocks() throws {
        let json = """
        {
          "period": { "key": "custom", "start": "2026-01-01", "end": "2026-01-31" },
          "nativeCurrency": "USD",
          "current": {
            "grossBalance": "0.0000", "totalDebt": "0.0000", "netWorth": "0.0000",
            "availableCredit": "0.0000", "buyingPower": "0.0000"
          },
          "series": [],
          "variation": { "startValue": "0.0000", "endValue": "0.0000", "absoluteChange": "0.0000", "percentChange": null },
          "forecast": null,
          "trm": null
        }
        """
        let response = try JSONDecoder().decode(OverviewResponse.self, from: Data(json.utf8))

        XCTAssertEqual(response.period.key, .custom)
        XCTAssertNil(response.variation?.percentChange)
        XCTAssertNil(response.forecast)
        XCTAssertNil(response.trm)
        XCTAssertTrue(response.series.isEmpty)
    }

    func testRejectsUnknownPeriodKey() {
        let json = #"{"key":"2Y","start":"2026-01-01","end":"2026-12-31"}"#
        XCTAssertThrowsError(try JSONDecoder().decode(OverviewPeriod.self, from: Data(json.utf8)))
    }
}

final class AccountsDecodingTests: XCTestCase {
    func testDecodesTreeWithSubaccountsAndCredits() throws {
        let response = try Fixture.decode(AccountsResponse.self, from: "accounts")

        XCTAssertEqual(response.nativeCurrency, "COP")
        XCTAssertEqual(response.accounts.count, 6)
        XCTAssertEqual(response.roots.map(\.account.name), ["Banco demo", "Préstamo demo"])

        let bank = response.roots[0]
        XCTAssertEqual(bank.subtreeBalanceNative, "2100000.0000")
        XCTAssertEqual(bank.children.map(\.account.kind), [.cajita, .cdt, .creditCard])
        XCTAssertEqual(bank.children[0].account.annualRateEa, "0.105000")
        XCTAssertEqual(bank.children[2].ownBalanceNative, "-150000.0000")
        XCTAssertEqual(bank.children[2].children.map(\.account.name), ["Subcuenta demo"])
    }

    func testDecodesCdtDetailAndCreditLimits() throws {
        let response = try Fixture.decode(AccountsResponse.self, from: "accounts")

        let cdt = try XCTUnwrap(response.roots[0].children[1].account.cdt)
        XCTAssertEqual(cdt.termDays, 180)
        XCTAssertEqual(cdt.status, .active)
        XCTAssertEqual(cdt.annualRateEa, "0.095000")

        let card = try XCTUnwrap(response.credits.products.first)
        XCTAssertEqual(card.kind, .creditCard)
        XCTAssertEqual(card.available, "850000.0000")
        XCTAssertEqual(response.credits.totals.currentDebt, "5150000.0000")
        XCTAssertNil(response.credits.products[1].creditLimit)
        XCTAssertNil(response.credits.products[1].availableNative)
    }

    func testCreditKindsAreCreditsOnly() {
        XCTAssertTrue(AccountKind.creditCard.isCredit)
        XCTAssertTrue(AccountKind.loan.isCredit)
        XCTAssertFalse(AccountKind.cajita.isCredit)
        XCTAssertFalse(AccountKind.cdt.isCredit)
    }
}

final class AnalysisDecodingTests: XCTestCase {
    func testDecodesAnalysisResponse() throws {
        let response = try Fixture.decode(AnalysisResponse.self, from: "analysis")

        XCTAssertEqual(response.status, .ready)
        XCTAssertTrue(response.period.live)
        XCTAssertEqual(response.components.map(\.label), ["Banco demo", "Efecto cambiario", "Flujos externos"])
        XCTAssertNil(response.components[2].points)

        let node = try XCTUnwrap(response.attribution?.nodes.first)
        XCTAssertEqual(node.assets?.first?.label, "Cajita demo")
        XCTAssertNil(node.assets?.first?.quantityEffect)

        let metrics = try XCTUnwrap(response.metrics)
        XCTAssertEqual(metrics.projection.basis, .cagr)
        XCTAssertEqual(metrics.projection.yieldGain, "21000.0000")
        XCTAssertEqual(response.forecast?.yieldGrowth?.balance, "200000.0000")
    }

    func testIndicatorOkInsufficientAndNA() throws {
        let risk = try Fixture.decode(AnalysisResponse.self, from: "analysis").risk
        let total = risk.total

        XCTAssertEqual(total.twr, .ok("1.69"))
        XCTAssertEqual(total.volatility, .insufficient(required: 30, available: 29))
        XCTAssertEqual(total.sharpe, .na(reason: "Sin tasa libre de riesgo verificada."))

        guard case .ok(let drawdown) = total.maxDrawdown else {
            return XCTFail("maxDrawdown debería venir con status ok")
        }
        XCTAssertEqual(drawdown.pct, "-1.20")
        XCTAssertEqual(drawdown.peakDate, "2026-12-10")
        XCTAssertFalse(drawdown.ongoing)

        XCTAssertEqual(total.bestDay, .ok(DayReturnDetail(pct: "0.90", date: "2026-12-18")))
    }

    func testIndicatorOfAccountWithoutReturns() throws {
        let risk = try Fixture.decode(AnalysisResponse.self, from: "analysis").risk
        let cajita = try XCTUnwrap(risk.accounts.first?.indicators)

        XCTAssertEqual(cajita.twr, .na(reason: "Sin capital al inicio del periodo."))
        XCTAssertEqual(cajita.volatility, .insufficient(required: 30, available: 0))
        XCTAssertEqual(risk.riskFree.origin, .none)
        XCTAssertNil(risk.riskFree.annualPct)
    }

    func testRejectsUnknownIndicatorStatus() {
        let json = #"{"status":"pendiente"}"#
        XCTAssertThrowsError(try JSONDecoder().decode(IndicatorValue<String>.self, from: Data(json.utf8)))
    }

    func testIndicatorRoundTrip() throws {
        let values: [IndicatorValue<String>] = [.ok("2.50"), .insufficient(required: 60, available: 12), .na(reason: "Sin datos")]
        for value in values {
            let data = try JSONEncoder().encode(value)
            XCTAssertEqual(try JSONDecoder().decode(IndicatorValue<String>.self, from: data), value)
        }
    }
}

final class CreditScoreDecodingTests: XCTestCase {
    func testDecodesHistoryAndChange() throws {
        let summary = try Fixture.decode(CreditScoreSummary.self, from: "credit-scores")

        XCTAssertEqual(summary.entries.map(\.score), [720, 745])
        XCTAssertEqual(summary.current?.score, 745)
        XCTAssertEqual(summary.previous?.recordedOn, "2026-06-01")
        XCTAssertEqual(summary.change, 25)
        XCTAssertEqual(summary.current?.source, "Bancolombia")
    }

    func testCreateRequestOmitsSourceWhenNil() throws {
        var request = CreateCreditScoreRequest(score: 700, recordedOn: "2026-12-30", idempotencyKey: "ios-score-0001")
        XCTAssertNil(try Fixture.object(of: request)["source"])

        request.source = "Datacrédito"
        XCTAssertEqual(try Fixture.object(of: request)["source"] as? String, "Datacrédito")
    }

    func testUpdateRequestSendsOnlyChangedFields() throws {
        var request = UpdateCreditScoreRequest(idempotencyKey: "ios-score-0002")
        request.score = 710
        let object = try Fixture.object(of: request)

        XCTAssertEqual(object["score"] as? Int, 710)
        XCTAssertNil(object["recordedOn"])
        XCTAssertNil(object["source"])
        XCTAssertEqual(object["idempotencyKey"] as? String, "ios-score-0002")
    }
}

final class PendingWriteDecodingTests: XCTestCase {
    func testDecodesPendingProposalWithJSONInput() throws {
        let write = try Fixture.decode(PendingWrite.self, from: "pending-write")

        XCTAssertEqual(write.actorType, .mcpClient)
        XCTAssertEqual(write.status, .pending)
        XCTAssertNil(write.auditLogId)
        XCTAssertEqual(write.inputJson["amount"], .string("50000"))
        XCTAssertEqual(write.inputJson["flags"], .array([.bool(true), .null, .number(1.5)]))
    }

    func testDecodesApprovalResponse() throws {
        let response = try Fixture.decode(ApprovePendingWriteResponse.self, from: "approve-pending-write")

        XCTAssertEqual(response.proposal.status, .approved)
        XCTAssertFalse(response.replayed)
        XCTAssertEqual(response.auditLogId, "3d116906-a3cc-4f57-bb90-9bed99dea1ef")
        XCTAssertEqual(
            response.result,
            .object(["id": .string("47422b44-8b64-47b8-b199-d5bf53a0c5c1"), "type": .string("expense")])
        )
    }

    func testDecodesAssistantActorType() throws {
        let json = #""gemini_assistant""#
        let actor = try JSONDecoder().decode(PendingWriteActorType.self, from: Data(json.utf8))
        XCTAssertEqual(actor, .geminiAssistant)
    }
}

final class SettingsDecodingTests: XCTestCase {
    func testDecodesSettings() throws {
        let settings = try Fixture.decode(UserSettings.self, from: "settings")

        XCTAssertEqual(settings.theme, .buckme)
        XCTAssertEqual(settings.nativeCurrency, .cop)
        XCTAssertFalse(settings.hideBalances)
        XCTAssertTrue(settings.aiConfirmWrites)
        XCTAssertNil(settings.avatarUrl)
        XCTAssertEqual(settings.riskFreeRateEa, "0.095000")
    }

    func testPatchSendsNullExplicitlyAndOmitsUnchangedFields() throws {
        var request = UpdateUserSettingsRequest(idempotencyKey: "ios-settings-01")
        request.displayName = .null
        request.hideBalances = true
        let object = try Fixture.object(of: request)

        XCTAssertTrue(object["displayName"] is NSNull)
        XCTAssertEqual(object["hideBalances"] as? Bool, true)
        XCTAssertNil(object["avatarUrl"])
        XCTAssertNil(object["theme"])
    }

    func testRejectsUnknownTheme() {
        let json = #"{"displayName":null,"avatarUrl":null,"nativeCurrency":"COP","theme":"rosa","hideBalances":false,"aiConfirmWrites":true,"riskFreeRateEa":null}"#
        XCTAssertThrowsError(try JSONDecoder().decode(UserSettings.self, from: Data(json.utf8)))
    }
}

final class AssistantDecodingTests: XCTestCase {
    func testDecodesThreadWithToolEvents() throws {
        let detail = try Fixture.decode(AssistantThreadDetail.self, from: "assistant-thread")

        XCTAssertEqual(detail.thread.title, "¿Cuánto tengo en cajitas?")
        XCTAssertEqual(detail.messages.map(\.role), [.user, .assistant])
        XCTAssertNil(detail.messages[0].toolCalls)

        let events = try XCTUnwrap(detail.messages[1].toolCalls)
        XCTAssertEqual(events[0].status, .ok)
        XCTAssertNil(events[0].proposalId)
        XCTAssertEqual(events[1].status, .pendingConfirmation)
        XCTAssertEqual(events[1].proposalId, "b9ecf093-2273-4f7a-8c9f-22b39c1a2349")
    }

    func testSendRequestDefaultsToGeneralMode() throws {
        let object = try Fixture.object(of: SendAssistantMessageRequest(content: "Hola"))
        XCTAssertEqual(object["mode"] as? String, "general")
        XCTAssertEqual(object["content"] as? String, "Hola")
    }
}

final class IntegrationDecodingTests: XCTestCase {
    func testDecodesStatusAndSyncPreview() throws {
        let data = try Fixture.data("integrations")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let decoder = JSONDecoder()

        let statusData = try JSONSerialization.data(withJSONObject: object["status"] as Any)
        let status = try decoder.decode(IntegrationStatus.self, from: statusData)
        XCTAssertEqual(status.provider, .ibkr)
        XCTAssertEqual(status.status, .ok)
        XCTAssertEqual(status.expiresAt, "2027-03-01")
        XCTAssertFalse(status.expiresSoon)

        let syncData = try JSONSerialization.data(withJSONObject: object["syncResult"] as Any)
        let sync = try decoder.decode(IntegrationSyncResult.self, from: syncData)
        XCTAssertEqual(sync.holdings, 1)
        XCTAssertEqual(sync.preview?.accounts.first?.holdings.first?.valueLocal, "2500.0000")
    }
}
