import XCTest
@testable import GarlicCore

final class GameCoverIndexTests:XCTestCase {
    func testIndexOnlyAcceptsKnownTitleIDsAndImageHost() {
        let bytes=Data(#"{"PPSA01284":"https://image.api.playstation.com/vulcan/a.png","PPSA01285":"https://evil.test/vulcan/b.png","../../test":"https://image.api.playstation.com/vulcan/c.png","PPSA01286":"http://image.api.playstation.com/vulcan/d.png"}"#.utf8)
        let index=GameCoverIndex.decode(bytes)
        XCTAssertEqual(index.count,1)
        XCTAssertNotNil(index["PPSA01284"])
    }
    func testRejectsCredentialsAndOtherPaths() {
        XCTAssertNil(GameCoverIndex.trustedURL("https://user:pass@image.api.playstation.com/vulcan/a.png"))
        XCTAssertNil(GameCoverIndex.trustedURL("https://image.api.playstation.com/other"))
        XCTAssertNil(GameCoverIndex.trustedURL("https://image.api.playstation.com:1234/vulcan/a.png"))
    }
}
