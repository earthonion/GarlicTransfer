import XCTest
@testable import GarlicCore

final class JBFirmwareTests:XCTestCase {
    func testFirmwareEligibility() {
        XCTAssertEqual(JBFirmware("13600000")?.description,"13.60")
        XCTAssertEqual(JBFirmware("11400005")?.description,"11.40")
        XCTAssertEqual(JBFirmware("09000000")?.description,"9.00")
        XCTAssertTrue(JBFirmware.eligible("13.60",limit:"13.60"))
        XCTAssertTrue(JBFirmware.eligible("09700000",limit:"13.60"))
        XCTAssertFalse(JBFirmware.eligible("13610000",limit:"13.60"))
        XCTAssertFalse(JBFirmware.eligible("unknown",limit:"13.60"))
        XCTAssertFalse(JBFirmware.eligible("13000000",limit:"13600000"))
        XCTAssertNil(JBFirmware.limit("13.6"))
        XCTAssertNil(JBFirmware("00.00"))
        XCTAssertNil(JBFirmware("-1.00"))
        XCTAssertTrue(JBFirmware("9.99")! < JBFirmware("10.00")!)
    }
}
