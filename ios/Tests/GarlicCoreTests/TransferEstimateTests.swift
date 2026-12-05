import XCTest
@testable import GarlicCore

final class TransferEstimateTests:XCTestCase {
    func testRateAndETA() {
        let result=TransferEstimate(received:10*1048576,expected:30*1048576,elapsed:2)
        XCTAssertEqual(result.mibPerSecond,5)
        XCTAssertEqual(result.secondsRemaining,4)
    }
    func testEarlyAndOverrun() {
        XCTAssertNil(TransferEstimate(received:0,expected:100,elapsed:0).secondsRemaining)
        XCTAssertNil(TransferEstimate(received:1,expected:100,elapsed:.nan).mibPerSecond)
        XCTAssertEqual(TransferEstimate(received:120,expected:100,elapsed:1).secondsRemaining,0)
    }
}
