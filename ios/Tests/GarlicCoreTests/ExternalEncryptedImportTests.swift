import Foundation
import XCTest
@testable import GarlicCore

final class ExternalEncryptedImportTests:XCTestCase {
    private func image(_ value:UInt8)->Data {
        var bytes=Data(repeating:value,count:0x900)
        bytes.replaceSubrange(0x800..<0x808,with:Data("pfsSKKey".utf8))
        return bytes
    }
    func testWrappedMultipleImages()throws {
        let one=image(1),two=image(2)
        let zip=try SaveOwner.storedZIP([.init(name:"game/sdimg_one",bytes:one),.init(name:"game/sdimg_two",bytes:two)],limit:65536)
        let entries=try SaveOwner.importEncryptedImages(zip,limit:65536)
        XCTAssertEqual(Set(entries.map(\.name)),Set(["sdimg_one","sdimg_two"]))
        XCTAssertEqual(entries.first(where:{$0.name=="sdimg_one"})?.bytes,one)
    }
    func testRejectMixedAndDuplicate()throws {
        let one=image(1)
        let mixed=try SaveOwner.storedZIP([.init(name:"sdimg_one",bytes:one),.init(name:"save.dat",bytes:Data([1]))],limit:65536)
        XCTAssertThrowsError(try SaveOwner.importEncryptedImages(mixed,limit:65536))
        let duplicate=try SaveOwner.storedZIP([.init(name:"a/sdimg_one",bytes:one),.init(name:"b/sdimg_one",bytes:one)],limit:65536)
        XCTAssertThrowsError(try SaveOwner.importEncryptedImages(duplicate,limit:65536))
    }
}
