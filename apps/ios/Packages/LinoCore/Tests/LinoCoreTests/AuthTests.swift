import Foundation
import XCTest
@testable import LinoCore

final class PKCETests: XCTestCase {
    /// Vector de la RFC 7636, apéndice B.
    private let rfcVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    private let rfcChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"

    func testChallengeMatchesRFC7636Vector() {
        XCTAssertEqual(PKCE.codeChallenge(forVerifier: rfcVerifier), rfcChallenge)
    }

    func testVerifierFromThirtyTwoBytesIsFortyThreeURLSafeCharacters() {
        let verifier = PKCE.makeVerifier(randomBytes: Data(repeating: 0, count: 32))

        XCTAssertEqual(verifier, String(repeating: "A", count: 43))
        XCTAssertEqual(verifier.count, 43)
    }

    func testRandomTokensAreURLSafeAndDiffer() {
        let first = PKCE.makeRandomToken()
        let second = PKCE.makeRandomToken()

        XCTAssertEqual(first.count, 43)
        XCTAssertNotEqual(first, second)
        XCTAssertFalse(first.contains(where: { "+/=".contains($0) }))
    }

    func testBase64URLDropsPaddingAndReplacesSymbols() {
        // 0xfb 0xff -> "+/8=" en base64 estándar.
        XCTAssertEqual(PKCE.base64URL(Data([0xfb, 0xff])), "-_8")
    }

    func testSHA256KnownVectorsWithSystemDigest() {
        XCTAssertEqual(hex(SHA256Digest.digest(Data())), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        XCTAssertEqual(hex(SHA256Digest.digest(Data("abc".utf8))), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    func testSHA256KnownVectorsWithPureFallback() {
        XCTAssertEqual(hex(PureSHA256.digest(Data())), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        XCTAssertEqual(hex(PureSHA256.digest(Data("abc".utf8))), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        // 56 bytes: el relleno ocupa un bloque extra.
        let twoBlocks = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
        XCTAssertEqual(hex(PureSHA256.digest(Data(twoBlocks.utf8))), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
    }

    func testPureFallbackMatchesSystemDigestAcrossBlockBoundaries() {
        for length in [0, 1, 55, 56, 63, 64, 65, 119, 120, 200] {
            let data = Data((0..<length).map { UInt8(truncatingIfNeeded: $0 &* 37 &+ 11) })
            XCTAssertEqual(PureSHA256.digest(data), SHA256Digest.digest(data), "longitud \(length)")
        }
    }

    func testAuthorizationURLCarriesPKCEAndClientParameters() throws {
        let request = try AuthorizationRequest(
            origin: URL(string: "https://lino.vercel.app")!,
            state: "estado-demo",
            codeVerifier: rfcVerifier
        )
        let components = try XCTUnwrap(URLComponents(url: request.url, resolvingAgainstBaseURL: false))
        let query = Dictionary(uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") })

        XCTAssertEqual(components.scheme, "https")
        XCTAssertEqual(components.host, "lino.vercel.app")
        XCTAssertEqual(components.path, "/oauth/authorize")
        XCTAssertEqual(query["response_type"], "code")
        XCTAssertEqual(query["client_id"], "lino-ios")
        XCTAssertEqual(query["redirect_uri"], "com.itscamilo.lino:/callback")
        XCTAssertEqual(query["scope"], "lino:read lino:write")
        XCTAssertEqual(query["state"], "estado-demo")
        XCTAssertEqual(query["code_challenge"], rfcChallenge)
        XCTAssertEqual(query["code_challenge_method"], "S256")
        XCTAssertEqual(request.codeVerifier, rfcVerifier)
    }

    func testAuthorizationRejectsPlainHTTPOrigin() {
        XCTAssertThrowsError(try AuthorizationRequest(origin: URL(string: "http://lino.vercel.app")!, state: "s", codeVerifier: rfcVerifier)) { error in
            XCTAssertEqual(error as? AuthorizationError, .invalidOrigin)
        }
    }

    func testCallbackReturnsCodeWhenStateMatches() throws {
        let url = URL(string: "com.itscamilo.lino:/callback?code=codigo-demo&state=xyz")!
        XCTAssertEqual(try AuthorizationCallback.parse(url, expectedState: "xyz"), "codigo-demo")
    }

    func testCallbackRejectsStateMismatch() {
        let url = URL(string: "com.itscamilo.lino:/callback?code=codigo-demo&state=otro")!
        assertCallbackError(url, expected: .stateMismatch)
    }

    func testCallbackWithoutStateIsMismatch() {
        let url = URL(string: "com.itscamilo.lino:/callback?error=access_denied")!
        assertCallbackError(url, expected: .stateMismatch)
    }

    func testCallbackReportsOAuthError() {
        let url = URL(string: "com.itscamilo.lino:/callback?error=access_denied&state=xyz")!
        assertCallbackError(url, expected: .denied("access_denied"))
    }

    func testCallbackWithoutCodeFails() {
        let url = URL(string: "com.itscamilo.lino:/callback?state=xyz")!
        assertCallbackError(url, expected: .missingCode)
    }

    func testCallbackRejectsOtherSchemeOrPath() {
        assertCallbackError(URL(string: "https://evil.example/callback?code=c&state=xyz")!, expected: .invalidCallback)
        assertCallbackError(URL(string: "com.itscamilo.lino:/otra?code=c&state=xyz")!, expected: .invalidCallback)
    }

    private func assertCallbackError(_ url: URL, expected: AuthorizationError, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertThrowsError(try AuthorizationCallback.parse(url, expectedState: "xyz"), file: file, line: line) { error in
            XCTAssertEqual(error as? AuthorizationError, expected, file: file, line: line)
        }
    }

    private func hex(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }
}
