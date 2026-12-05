import XCTest
@testable import GarlicCore

final class SaveDependencyGraphTests:XCTestCase {
    func testOnlyDescendantsRemoved() {
        let original=UUID(),decrypt=UUID(),encrypt=UUID(),resign=UUID(),other=UUID(),otherChild=UUID()
        let links:[SaveDependencyGraph.Link]=[
            .init(id:decrypt,parent:original),.init(id:encrypt,parent:decrypt),
            .init(id:resign,parent:encrypt),.init(id:otherChild,parent:other)
        ]
        XCTAssertEqual(SaveDependencyGraph.descendants(of:original,links:links),Set([decrypt,encrypt,resign]))
        XCTAssertEqual(SaveDependencyGraph.descendants(of:decrypt,links:links),Set([encrypt,resign]))
        XCTAssertTrue(SaveDependencyGraph.descendants(of:resign,links:links).isEmpty)
    }
    func testCycleTerminates() {
        let a=UUID(),b=UUID()
        XCTAssertEqual(SaveDependencyGraph.descendants(of:a,links:[.init(id:a,parent:b),.init(id:b,parent:a)]),Set([b]))
    }
    func testBulkSelectionDeduplicatesOverlappingChains() {
        let original=UUID(),decrypt=UUID(),encrypt=UUID(),other=UUID(),otherChild=UUID()
        let links:[SaveDependencyGraph.Link]=[
            .init(id:decrypt,parent:original),.init(id:encrypt,parent:decrypt),.init(id:otherChild,parent:other)
        ]
        XCTAssertEqual(SaveDependencyGraph.closure(of:[original,decrypt,encrypt],links:links),Set([original,decrypt,encrypt]))
        XCTAssertEqual(SaveDependencyGraph.closure(of:[decrypt,other],links:links),Set([decrypt,encrypt,other,otherChild]))
        XCTAssertTrue(SaveDependencyGraph.closure(of:[],links:links).isEmpty)
    }
}
