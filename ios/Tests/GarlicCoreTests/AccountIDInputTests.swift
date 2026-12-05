import XCTest
@testable import GarlicCore

final class AccountIDInputTests:XCTestCase {
    func testLimitsTypingAndPaste() {
        XCTAssertEqual(AccountID.limitedInput(""),"")
        XCTAssertEqual(AccountID.limitedInput("12Ab"),"12Ab")
        XCTAssertEqual(AccountID.limitedInput("1234567890ABCDEF"),"1234567890ABCDEF")
        XCTAssertEqual(AccountID.limitedInput("1234567890ABCDEF99"),"1234567890ABCDEF")
    }
    func testDoesNotReverseOrSilentlyFilterCharacters() {
        let value=AccountID.limitedInput("1234567890ABCDEZ")
        XCTAssertEqual(value,"1234567890ABCDEZ")
        XCTAssertFalse(AccountID.valid(value))
    }
}
