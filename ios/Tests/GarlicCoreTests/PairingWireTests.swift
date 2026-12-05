import XCTest
@testable import GarlicCore
#if canImport(CryptoKit)
import CryptoKit
#endif

final class PairingWireTests:XCTestCase {
    func testReply() throws {
        let launch=try XCTUnwrap(PairingWire.reply(command:"LAUNCH4",localIP:"192.168.1.9",firmware:"14200007"))
        XCTAssertTrue(String(decoding:launch,as:UTF8.self).contains("host-address:00000000000000000000ffffc0a80109"))
        XCTAssertNil(PairingWire.reply(command:"OTHER",localIP:"192.168.1.9",firmware:"14200007"))
    }
    func testRecordAndIdentity() throws {
        let header=PairingWire.le64(8)+PairingWire.le64(2)+PairingWire.le64(16)
        XCTAssertEqual(try PairingWire.recordSize(header,sequence:2),16)
        XCTAssertThrowsError(try PairingWire.recordSize(header,sequence:1))
        let body=Data(repeating:0x42,count:32)+Data([1,2,3,4,5,6])+Data(repeating:0,count:50)
        XCTAssertEqual(try PairingWire.prefix(body:body,hostID:"010203040506"),Data(repeating:0x42,count:32))
        XCTAssertThrowsError(try PairingWire.prefix(body:body,hostID:"010203040507"))
    }
    #if canImport(CryptoKit)
    func testAuthenticatedRecord() throws {
        let key = Data(repeating:7,count:16)
        let prefix = Data([1,2,3,4])
        var header = PairingWire.le64(8)
        header.append(PairingWire.le64(0))
        header.append(PairingWire.le64(16))
        // Independent Python cryptography AESGCM reference vectors.
        let completion = try XCTUnwrap(PairingWire.hexBytes("6ecc31e9b1d673fef7417847769faaf2cae4e8db06a98fa67684dca952db07aa"))
        let message = try XCTUnwrap(PairingWire.hexBytes("06a95d85ded673fef7417847769faae9d5864a390875e5ec7a3069db5bc89024"))
        XCTAssertEqual(try PairingWire.openRecord(header:header,encrypted:completion,key:key,noncePrefix:prefix,sequence:0),Data())
        XCTAssertEqual(try PairingWire.openRecord(header:header,encrypted:message,key:key,noncePrefix:prefix,sequence:0),Data("hello".utf8))
        var corrupt = Array(completion)
        corrupt[0] ^= 1
        XCTAssertThrowsError(try PairingWire.openRecord(header:header,encrypted:Data(corrupt),key:key,noncePrefix:prefix,sequence:0))
        XCTAssertThrowsError(try PairingWire.openRecord(header:header,encrypted:completion,key:Data(repeating:8,count:16),noncePrefix:prefix,sequence:0))
        // A non-zero-based input slice must work too.
        var container = Data([0xff])
        container.append(completion)
        XCTAssertEqual(try PairingWire.openRecord(header:header,encrypted:container.dropFirst(),key:key,noncePrefix:prefix,sequence:0),Data())
    }
    #endif
}
