import Foundation
import XCTest
@testable import GarlicCore

final class WorkerLogFramerTests:XCTestCase {
    func testFragmentedBannerAndUTF8(){
        var framer=WorkerLogFramer()
        XCTAssertEqual(framer.append(Data("Garlic log ".utf8)),[])
        XCTAssertEqual(framer.append(Data("stream\n".utf8)),["Garlic log stream"])
        let bytes=Array("é\r\nsecond\n".utf8)
        XCTAssertEqual(framer.append(Data(bytes.prefix(1))),[])
        XCTAssertEqual(framer.append(Data(bytes.dropFirst())),["é","second"])
    }
    func testOversizedLineIsDiscardedUntilNewline(){
        var framer=WorkerLogFramer()
        XCTAssertEqual(framer.append(Data(repeating:65,count:5000)),[])
        XCTAssertEqual(framer.append(Data("secret fragment\nvalid\n".utf8)),["valid"])
    }
    func testLimitExcludesSplitCRLFButCountsEmbeddedCR(){
        var framer=WorkerLogFramer()
        let line=String(repeating:"a",count:4096)
        XCTAssertEqual(framer.append(Data((line+"\r").utf8)),[])
        XCTAssertEqual(framer.append(Data("\n".utf8)),[line])
        XCTAssertEqual(framer.append(Data((line+"\rx\nnext\n").utf8)),["next"])
    }
    func testIncompleteLineIsNotExposed(){
        var framer=WorkerLogFramer()
        XCTAssertEqual(framer.append(Data("workerKey=".utf8)),[])
        XCTAssertEqual(framer.append(Data("example\n".utf8)),["workerKey=example"])
    }
}
