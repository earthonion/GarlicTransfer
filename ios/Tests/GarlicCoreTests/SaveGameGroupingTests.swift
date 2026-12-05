import XCTest
@testable import GarlicCore

final class SaveGameGroupingTests:XCTestCase {
    struct Entry {let title:String;let name:String;let date:Date?}
    func testGroupingSearchAndNewestFirst() {
        let first=Entry(title:"PPSA00001",name:"old",date:Date(timeIntervalSince1970:1))
        let second=Entry(title:"PPSA00001",name:"new",date:Date(timeIntervalSince1970:2))
        let other=Entry(title:"PPSA00002",name:"other",date:nil)
        let input=[first,second,other]
        func group(_ search:String)->[SaveGameGroup<Entry>] {
            SaveGameGrouping.groups(input,key:{$0.title},title:{$0=="PPSA00001" ? "Example Game" : "Unknown game"},date:{$0.date},search:search,values:{[$0.name]})
        }
        XCTAssertEqual(group("").count,2)
        XCTAssertEqual(group("example").first?.entries.map(\.name),["new","old"])
        XCTAssertEqual(group("PPSA00002").first?.entries.map(\.name),["other"])
        XCTAssertEqual(group("example new").first?.entries.map(\.name),["new"])
    }
    func testTitleLineage() {
        let parent=[3:2,2:1,4:3,5:6,6:5]
        let original=[1:"ppsa00001"]
        let target=[4:"PPSA00002"]
        func title(_ id:Int)->String? {
            SaveGameGrouping.resolve(id,target:{target[$0]},parent:{parent[$0]},original:{original[$0]})
        }
        XCTAssertEqual(title(3),"PPSA00001")
        XCTAssertEqual(title(4),"PPSA00002")
        XCTAssertNil(title(5))
        XCTAssertNil(title(7))
        XCTAssertNil(SaveGameGrouping.titleID("unverified"))
    }
}
