import Foundation
import XCTest
@testable import GarlicCore

final class UpdateIPATests:XCTestCase {
    func testExtractOnlyExpectedIPA()throws {
        let inner=try SaveOwner.storedZIP([
            .init(name:"Payload/GarlicTransferIOS.app/Info.plist",bytes:Data([1])),
            .init(name:"Payload/GarlicTransferIOS.app/GarlicTransferIOS",bytes:Data([2]))
        ],limit:65536)
        let outer=try SaveOwner.storedZIP([.init(name:"GarlicTransfer-iOS-prototype-unsigned.ipa",bytes:inner)],limit:65536)
        XCTAssertEqual(try SaveOwner.updateIPA(outer),inner)
        let renamed=try SaveOwner.storedZIP([.init(name:"GarlicTransfer-iOS-0.4.97.ipa",bytes:inner)],limit:65536)
        XCTAssertEqual(try SaveOwner.updateIPA(renamed),inner)
        let wrong=try SaveOwner.storedZIP([.init(name:"Other.ipa",bytes:inner)],limit:65536)
        XCTAssertThrowsError(try SaveOwner.updateIPA(wrong))
        let invalid=try SaveOwner.storedZIP([.init(name:"GarlicTransfer-iOS-prototype-unsigned.ipa",bytes:Data(repeating:0,count:100))],limit:65536)
        XCTAssertThrowsError(try SaveOwner.updateIPA(invalid))
    }
}
