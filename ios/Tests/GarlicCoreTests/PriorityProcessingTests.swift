import XCTest
@testable import GarlicCore

final class PriorityProcessingTests:XCTestCase {
    func testDefaultsAndManualOverride() {
        XCTAssertEqual(QueueProcessingMode.preferred(priority:true,manual:nil),.fast)
        XCTAssertEqual(QueueProcessingMode.preferred(priority:false,manual:nil),.standard)
        XCTAssertEqual(QueueProcessingMode.preferred(priority:true,manual:.standard),.standard)
        XCTAssertEqual(QueueProcessingMode.preferred(priority:false,manual:.fast),.fast)
    }
    func testOnlyActiveAuthorizedPriorityQualifies()throws {
        let now=Date(timeIntervalSince1970:0)
        let active=Credentials(worker_key:"key",installation_id:"installation",username:"example",supporter:true,supporter_until:"2030-01-01T00:00:00Z")
        XCTAssertTrue(active.activePriority(at:now))
        XCTAssertFalse(active.activePriority(at:Date(timeIntervalSince1970:2200000000)))
        XCTAssertFalse(Credentials(worker_key:"key",installation_id:"",username:nil,supporter:true,supporter_until:"2030-01-01T00:00:00Z").activePriority(at:now))
        let legacy=try JSONDecoder().decode(Credentials.self,from:Data(#"{"worker_key":"key","installation_id":"installation","username":"example"}"#.utf8))
        XCTAssertFalse(legacy.activePriority(at:now))
        XCTAssertFalse(Credentials(worker_key:"key",installation_id:"installation",username:"example",supporter:true,supporter_until:nil).activePriority(at:now))
    }
}
