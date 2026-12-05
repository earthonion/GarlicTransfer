import XCTest
@testable import GarlicCore

final class DestinationTitlesTests:XCTestCase {
    func testValidUniqueTitleIDs() {
        XCTAssertEqual(DestinationTitles.normalized(["ppsa01284"," PPSA01284 ","CUSA12345","123","PPSA01285"]),["PPSA01284","PPSA01285"])
    }
    func testDownloadedFallbackDoesNotDuplicateCatalogue() {
        XCTAssertEqual(DestinationTitles.localOnly(console:["PPSA01284"],downloaded:["ppsa01284","PPSA01285"]),["PPSA01285"])
    }
    func testSearchByNameAndIDKeepsRegionsSeparate() {
        let index=GameTitleIndex(tsv:"PPSA01284\tReturnal\nPPSA01285\tReturnal\nPPSA12345\tExample")
        let ids=["PPSA01285","PPSA12345","PPSA01284"]
        XCTAssertEqual(DestinationTitles.matching(ids,query:"returnal",index:index),["PPSA01284","PPSA01285"])
        XCTAssertEqual(DestinationTitles.matching(ids,query:"returnal 01285",index:index),["PPSA01285"])
        XCTAssertEqual(DestinationTitles.matching(["PPSA99999"],query:"99999",index:index),["PPSA99999"])
    }
}
