import Foundation
import XCTest
@testable import LinoCore

final class MoneyFormatTests: XCTestCase {
    func testCOPUsesNoDecimalsAndDotGrouping() {
        XCTAssertEqual(LinoFormat.money("1234567", currency: "COP"), "$ 1.234.567")
        XCTAssertEqual(LinoFormat.money("1234.5", currency: "COP"), "$ 1.235")
        XCTAssertEqual(LinoFormat.money("2.5", currency: "COP"), "$ 3")
        XCTAssertEqual(LinoFormat.money("-2.5", currency: "COP"), "-$ 3")
    }

    func testUSDUsesTwoDecimalsAndUSPrefix() {
        XCTAssertEqual(LinoFormat.money("12.5", currency: "USD"), "US$ 12,50")
        XCTAssertEqual(LinoFormat.money("0.0001", currency: "USD"), "US$ 0,00")
        XCTAssertEqual(LinoFormat.money("999999999999.9999", currency: "USD"), "US$ 1.000.000.000.000,00")
    }

    func testOtherCurrencies() {
        XCTAssertEqual(LinoFormat.money("1234.5", currency: "EUR"), "€ 1.234,50")
        XCTAssertEqual(LinoFormat.money("10", currency: "MXN"), "MX$ 10,00")
        XCTAssertEqual(LinoFormat.money("10", currency: "BRL"), "R$ 10,00")
        XCTAssertEqual(LinoFormat.money("10", currency: "GBP"), "£ 10,00")
        XCTAssertEqual(LinoFormat.money("1000", currency: "CHF"), "CHF 1.000,00")
    }

    func testNegativeAndSignedRules() {
        XCTAssertEqual(LinoFormat.money("-1500.4", currency: "COP"), "-$ 1.500")
        XCTAssertEqual(LinoFormat.money("1500", currency: "COP", signed: true), "+$ 1.500")
        XCTAssertEqual(LinoFormat.money("0", currency: "COP", signed: true), "$ 0")
        XCTAssertEqual(LinoFormat.money("-0.3", currency: "COP"), "$ 0")
    }

    func testHiddenBalancesReplaceAmount() {
        XCTAssertEqual(LinoFormat.money("-1500", currency: "COP", signed: true, hidden: true), "••••")
    }

    func testInvalidDecimalShowsDash() {
        XCTAssertEqual(LinoFormat.money("abc", currency: "COP"), "—")
        XCTAssertEqual(LinoFormat.money("1e5", currency: "COP"), "—")
        XCTAssertEqual(LinoFormat.money("+5", currency: "COP"), "—")
        XCTAssertEqual(LinoFormat.money("1.", currency: "COP"), "—")
    }
}

final class PercentAndPointsFormatTests: XCTestCase {
    func testPercentUsesCommaAndTwoDecimals() {
        XCTAssertEqual(LinoFormat.percent("3.2"), "3,20 %")
        XCTAssertEqual(LinoFormat.percent("12.345"), "12,35 %")
        XCTAssertEqual(LinoFormat.percent("1234.5"), "1.234,50 %")
    }

    func testPercentSignRules() {
        XCTAssertEqual(LinoFormat.percent("-1.05", signed: true), "-1,05 %")
        XCTAssertEqual(LinoFormat.percent("5", signed: true), "+5,00 %")
        XCTAssertEqual(LinoFormat.percent("0", signed: true), "0,00 %")
        XCTAssertEqual(LinoFormat.percent("-0.001"), "0,00 %")
    }

    func testPercentNilAndInvalid() {
        XCTAssertEqual(LinoFormat.percent(nil), "—")
        XCTAssertEqual(LinoFormat.percent("x"), "—")
    }

    func testPointsUseOneDecimal() {
        XCTAssertEqual(LinoFormat.points("1.1"), "1,1 pp")
        XCTAssertEqual(LinoFormat.points("1.1", signed: true), "+1,1 pp")
        XCTAssertEqual(LinoFormat.points("-0.04", signed: true), "0,0 pp")
    }
}

final class DateFormatTests: XCTestCase {
    func testDateOnlyIsShortSpanishWithoutLeadingZero() {
        XCTAssertEqual(LinoFormat.dateOnly("2027-01-01"), "1 ene 2027")
        XCTAssertEqual(LinoFormat.dateOnly("2026-12-30"), "30 dic 2026")
    }

    func testDateOnlyKeepsInvalidInput() {
        XCTAssertEqual(LinoFormat.dateOnly("nope"), "nope")
        XCTAssertEqual(LinoFormat.dateOnly("2026-13-01"), "2026-13-01")
    }

    func testDateTimeShowsBogotaClock() {
        XCTAssertEqual(LinoFormat.dateTime("2026-12-30T20:04:00.000Z"), "30 dic 2026, 15:04")
        XCTAssertEqual(LinoFormat.dateTime("2026-12-31T04:00:00.000Z"), "30 dic 2026, 23:00")
    }

    func testDateTimeAcceptsWithoutFraction() {
        XCTAssertEqual(LinoFormat.dateTime("2026-12-31T04:00:00Z"), "30 dic 2026, 23:00")
    }

    func testDateTimeKeepsInvalidInput() {
        XCTAssertEqual(LinoFormat.dateTime("ayer"), "ayer")
    }

    func testTodayInBogotaCrossesDayBoundaryAtBogotaMidnight() throws {
        let formatter = ISO8601DateFormatter()
        let before = try XCTUnwrap(formatter.date(from: "2027-01-01T04:59:00Z"))
        let after = try XCTUnwrap(formatter.date(from: "2027-01-01T05:00:00Z"))

        // 04:59 UTC son las 23:59 del 31 de diciembre en Bogotá (UTC-5, sin horario de verano).
        XCTAssertEqual(LinoFormat.todayInBogota(now: before), "2026-12-31")
        XCTAssertEqual(LinoFormat.todayInBogota(now: after), "2027-01-01")
        XCTAssertEqual(LinoFormat.todayInBogota(now: try XCTUnwrap(formatter.date(from: "2027-01-01T03:00:00Z"))), "2026-12-31")
    }
}

final class DecimalTextTests: XCTestCase {
    func testParseAcceptsOnlyApiDecimals() {
        XCTAssertNotNil(DecimalText.parse("-0.5"))
        XCTAssertNotNil(DecimalText.parse("10"))
        XCTAssertNil(DecimalText.parse("+1"))
        XCTAssertNil(DecimalText.parse(".5"))
        XCTAssertNil(DecimalText.parse("1e3"))
        XCTAssertNil(DecimalText.parse(" 1"))
        XCTAssertNil(DecimalText.parse("-"))
    }

    func testRoundHalfAwayFromZero() throws {
        let half = try XCTUnwrap(DecimalText.parse("0.125"))
        XCTAssertEqual(DecimalText.fixed(half, scale: 2), "0.13")
        let negative = try XCTUnwrap(DecimalText.parse("-0.125"))
        XCTAssertEqual(DecimalText.fixed(negative, scale: 2), "-0.13")
    }

    func testFixedPadsDecimals() throws {
        XCTAssertEqual(DecimalText.fixed(try XCTUnwrap(DecimalText.parse("1.5")), scale: 4), "1.5000")
        XCTAssertEqual(DecimalText.fixed(try XCTUnwrap(DecimalText.parse("7")), scale: 0), "7")
    }

    func testSumIsExactAtMoneyScale() throws {
        XCTAssertEqual(try DecimalText.sum(["1.0000", "-0.5000", "0.0001"]), "0.5001")
        XCTAssertEqual(try DecimalText.sum(["0.0000", "-0.0000"]), "0.0000")
    }

    func testSumRejectsInvalidText() {
        XCTAssertThrowsError(try DecimalText.sum(["1.0000", "nada"])) { error in
            XCTAssertEqual(error as? DecimalTextError, .invalid("nada"))
        }
    }
}
