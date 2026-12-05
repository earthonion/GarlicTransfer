import XCTest
@testable import GarlicCore

final class SaveOwnerTests:XCTestCase {
    private func sfo(_ owner:[UInt8]) -> Data {
        var b = Data([0,80,83,70])
        func put(_ v:UInt32,_ n:Int) { for i in 0..<n { b.append(UInt8(truncatingIfNeeded:v >> (8*i))) } }
        put(0x101,4); put(36,4); put(48,4); put(1,4)
        put(0,2); put(4,2); put(8,4); put(8,4); put(0,4)
        b.append(contentsOf:Array("ACCOUNT_ID".utf8)); b.append(contentsOf:[0,0]); b.append(contentsOf:owner)
        return b
    }
    private func zip(_ entries:[(String,Data)]) -> Data {
        var b = Data(), central = Data()
        func le(_ v:UInt32,_ n:Int)->Data { Data((0..<n).map{UInt8(truncatingIfNeeded:v >> (8*$0))}) }
        func crc(_ d:Data)->UInt32 {
            var c:UInt32=0xffffffff
            for byte in d { c ^= UInt32(byte); for _ in 0..<8 { c = (c >> 1) ^ ((c & 1) == 1 ? 0xedb88320 : 0) } }
            return ~c
        }
        for (name,data) in entries {
            let n=Data(name.utf8), off=UInt32(b.count), size=UInt32(data.count), check=crc(data)
            b.append(le(0x04034b50,4))
            b.append(le(20,2))
            b.append(Data(repeating:0,count:8))
            b.append(le(check,4))
            b.append(le(size,4))
            b.append(le(size,4))
            b.append(le(UInt32(n.count),2))
            b.append(le(0,2))
            b.append(n)
            b.append(data)
            central.append(le(0x02014b50,4))
            central.append(le(20,2))
            central.append(le(20,2))
            central.append(Data(repeating:0,count:8))
            central.append(le(check,4))
            central.append(le(size,4))
            central.append(le(size,4))
            central.append(le(UInt32(n.count),2))
            central.append(Data(repeating:0,count:12))
            central.append(le(off,4))
            central.append(n)
        }
        let offset=UInt32(b.count)
        b += central
        b.append(le(0x06054b50,4))
        b.append(Data(repeating:0,count:4))
        b.append(le(UInt32(entries.count),2))
        b.append(le(UInt32(entries.count),2))
        b.append(le(UInt32(central.count),4))
        b.append(le(offset,4))
        b.append(le(0,2))
        return b
    }
    func testExactBytes() throws {
        XCTAssertEqual(try SaveOwner.fromSFO(sfo([0x01,0x23,0x45,0x67,0x89,0xab,0xcd,0xef])),"0123456789abcdef")
    }
    func testMalformedAndZero() {
        XCTAssertThrowsError(try SaveOwner.fromSFO(Data([0])))
        XCTAssertThrowsError(try SaveOwner.fromSFO(sfo(Array(repeating:0,count:8))))
    }
    func testZIPAndMissing() throws {
        let source=sfo([1,2,3,4,5,6,7,8])
        XCTAssertEqual(try SaveOwner.fromZIP(zip([("DATA/sce_sys/param.sfo",source)])),"0102030405060708")
        XCTAssertNil(try SaveOwner.fromZIP(zip([("game.dat",Data([1]))])))
    }
    func testRejectConflictingAndTraversal() {
        let first=sfo([1,2,3,4,5,6,7,8]), other=sfo([8,7,6,5,4,3,2,1])
        XCTAssertThrowsError(try SaveOwner.fromZIP(zip([("a/sce_sys/param.sfo",first),("b/sce_sys/param.sfo",other)])))
        XCTAssertThrowsError(try SaveOwner.fromZIP(zip([("../sce_sys/param.sfo",first)])))
    }

    func testSingleSaveHandoff() throws {
        let metadata = sfo([1,2,3,4,5,6,7,8])
        let archive = zip([("save/sce_sys/param.sfo",metadata),("save/game.dat",Data([7,8,9]))])
        XCTAssertNoThrow(try SaveOwner.validateEncryptArchive(archive))
        XCTAssertThrowsError(try SaveOwner.validateEncryptArchive(zip([("a/sce_sys/param.sfo",metadata),("b/sce_sys/param.sfo",metadata)])))
        XCTAssertThrowsError(try SaveOwner.validateEncryptArchive(zip([("a/sce_sys/param.sfo",metadata),("../escape",Data([1]))])))
    }
    func testRawImageHandoff() throws {
        let bytes = Data([1,2,3,4,5])
        let image = try SaveOwner.encryptedImage(zip([("save.bin",bytes)]),limit:16)
        XCTAssertEqual(image.name,"save.bin")
        XCTAssertEqual(image.bytes,bytes)
        XCTAssertThrowsError(try SaveOwner.encryptedImage(zip([("save.bin",bytes)]),limit:4))
        XCTAssertThrowsError(try SaveOwner.encryptedImage(zip([("save.bin",bytes),("second.bin",bytes)]),limit:16))
        XCTAssertThrowsError(try SaveOwner.encryptedImage(zip([("../save.bin",bytes)]),limit:16))
    }
    func testCombinedDecryptedWorkspaceImport()throws {
        let metadata=sfo([1,2,3,4,5,6,7,8])
        var entries:[SaveOwner.HandoffEntry]=[]
        for (slot,byte) in [("slotA",UInt8(1)),("slotB",UInt8(2))] {
            entries += [
                .init(name:slot+"/sce_sys/param.sfo",bytes:metadata),
                .init(name:slot+"/sce_sys/keystone",bytes:Data([byte])),
                .init(name:slot+"/chives.json",bytes:Data("{}".utf8)),
                .init(name:slot+"/save.dat",bytes:Data([byte]))
            ]
        }
        let archive=try SaveOwner.storedZIP(entries,limit:65536)
        let imported=try SaveOwner.importDecryptedArchives(archive,limit:65536)
        XCTAssertEqual(imported.map(\.name),["slotA.zip","slotB.zip"])
        for (index,entry) in imported.enumerated() {
            XCTAssertEqual(try SaveOwner.fromZIP(entry.bytes),"0102030405060708")
            var files:[String:Data]=[:]
            try SaveOwner.visitArchiveFiles(entry.bytes){files[$0]=$1}
            XCTAssertEqual(files["save.dat"],Data([UInt8(index+1)]))
            XCTAssertEqual(files.count,4)
        }
        XCTAssertThrowsError(try SaveOwner.importEncryptedImages(archive,limit:65536))
        let loose=try SaveOwner.storedZIP(entries+[.init(name:"loose.dat",bytes:Data([1]))],limit:65536)
        XCTAssertThrowsError(try SaveOwner.importDecryptedArchives(loose,limit:65536))
        let incomplete=try SaveOwner.storedZIP(entries.filter{$0.name != "slotB/chives.json"},limit:65536)
        XCTAssertThrowsError(try SaveOwner.importDecryptedArchives(incomplete,limit:65536))
        XCTAssertThrowsError(try SaveOwner.importDecryptedArchives(archive,limit:32))
        let single=try SaveOwner.storedZIP(Array(entries.prefix(4)),limit:65536)
        XCTAssertEqual(try SaveOwner.importDecryptedArchives(single,limit:65536).first?.bytes,single)
    }
}
