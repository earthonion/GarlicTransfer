import XCTest
@testable import GarlicCore
final class RegionTests:XCTestCase {
    private func fixture()->Data {
        var data=Data([0,80,83,70])
        data.append(DownloadWire.le32(0x101));data.append(DownloadWire.le32(52));data.append(DownloadWire.le32(72));data.append(DownloadWire.le32(2))
        data.append(DownloadWire.le16(0));data.append(DownloadWire.le16(0x0204));data.append(DownloadWire.le32(10));data.append(DownloadWire.le32(12));data.append(DownloadWire.le32(0))
        data.append(DownloadWire.le16(9));data.append(DownloadWire.le16(4));data.append(DownloadWire.le32(8));data.append(DownloadWire.le32(8));data.append(DownloadWire.le32(12))
        data.append(Data("TITLE_ID\0ACCOUNT_ID\0".utf8))
        data.append(Data("PPSA12345\0".utf8));data.append(Data(repeating:0,count:2));data.append(Data([1,2,3,4,5,6,7,8]))
        return data
    }
    func testRegionCopy()throws {
        let original=fixture()
        let (patched,source)=try SaveOwner.patchRegionSFO(original,target:"PPSA54321")
        XCTAssertEqual(source,"PPSA12345")
        XCTAssertEqual(try SaveOwner.fromSFO(patched),"0102030405060708")
        XCTAssertEqual(try SaveOwner.patchRegionSFO(patched,target:"PPSA12345").0,original)
        let entries=[SaveOwner.HandoffEntry(name:"sce_sys/param.sfo",bytes:original),.init(name:"sce_sys/keystone",bytes:Data(repeating:1,count:96)),.init(name:"chives.json",bytes:Data(#"{"title_id":"PPSA12345"}"#.utf8)),.init(name:"PS5IMAGE",bytes:Data([1]))]
        let archive=try SaveOwner.storedZIP(entries,limit:65536)
        let region=try SaveOwner.prepareRegion(archive,target:"PPSA54321",keystone:Data(repeating:2,count:96),limit:65536)
        XCTAssertEqual(try SaveOwner.fromZIP(region),"0102030405060708")
        XCTAssertThrowsError(try SaveOwner.prepareRegion(archive,target:"PPSA54321",keystone:Data([1]),limit:65536))
        XCTAssertThrowsError(try SaveOwner.patchRegionSFO(original,target:"bad"))
    }
}
