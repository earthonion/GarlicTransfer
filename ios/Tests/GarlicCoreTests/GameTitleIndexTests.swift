import XCTest
@testable import GarlicCore

final class GameTitleIndexTests:XCTestCase {
    func testLookupAndSearch() {
        let index=GameTitleIndex(tsv:"PPSA01284\tReturnal\nPPSA12345\tTest Game\ninvalid\tIgnore\n")
        XCTAssertEqual(index.name(for:"ppsa01284"),"Returnal")
        XCTAssertNil(index.name(for:"PPSA99999"))
        XCTAssertTrue(index.matches(query:"returnal alice",values:["Returnal","Alice","PPSA01284"]))
        XCTAssertFalse(index.matches(query:"returnal bob",values:["Returnal","Alice"]))
    }
}
