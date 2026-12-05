import XCTest
@testable import GarlicCore

final class LocalWorkerArchiveTests:XCTestCase {
    func testParameters()throws {
        XCTAssertEqual(try LocalWorkerArchive.parameters(operation:.decrypt,account:"",targetTitle:nil)["include_sce_sys"] as? Bool,true)
        XCTAssertEqual(try LocalWorkerArchive.parameters(operation:.encrypt,account:"0102030405060708",targetTitle:"PPSA12345")["account_id"] as? String,"0102030405060708")
        XCTAssertThrowsError(try LocalWorkerArchive.parameters(operation:.resign,account:"bad",targetTitle:nil))
        XCTAssertThrowsError(try LocalWorkerArchive.parameters(operation:.decrypt,account:"",targetTitle:"PPSA12345"))
        XCTAssertTrue(QueueRecovery.canRemoveLocally(phase:"local-interrupted",hasOutput:false,hasDependents:false))
        XCTAssertFalse(QueueRecovery.isUnconfirmed(phase:"local-interrupted",hasJob:false))
    }
    func testRawImagePackaging()throws {
        let folder=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
        defer{try? FileManager.default.removeItem(at:folder)}
        let file=folder.appendingPathComponent("save")
        var image=Data(repeating:0,count:4096)
        image.replaceSubrange(0x800..<0x808,with:"pfsSKKey".utf8)
        try image.write(to:file)
        let zip=try LocalWorkerArchive.input(file:file,operation:.resign)
        XCTAssertEqual(try SaveOwner.encryptedImage(zip,limit:8192).bytes,image)
    }
}
