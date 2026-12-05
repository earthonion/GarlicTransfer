import XCTest
@testable import GarlicCore
final class WorkerTests: XCTestCase {
    func testWorkerInputLimit() throws {
        XCTAssertEqual(WorkerClient.maxInput, 80 * 1024 * 1024)
        XCTAssertThrowsError(try WorkerClient.multipart(operation:.decrypt,account:"",filename:"empty",input:Data(),boundary:"TEST"))
        XCTAssertThrowsError(try WorkerClient.multipart(operation:.decrypt,account:"",filename:"oversized",input:Data(count:WorkerClient.maxInput+1),boundary:"TEST"))
        let body = try WorkerClient.multipart(operation:.decrypt,account:"",filename:"at-limit",input:Data(count:WorkerClient.maxInput),boundary:"TEST")
        XCTAssertGreaterThan(body.count, WorkerClient.maxInput)
    }
    func testAccount() { XCTAssertTrue(AccountID.valid("0123456789abcdef")); XCTAssertFalse(AccountID.valid("abcdefghijklmnop")); XCTAssertEqual(AccountID.reversed("0123456789abcdef"), "efcdab8967452301") }
    func testRetry() { XCTAssertTrue(RetryPolicy.recoverable(502)); XCTAssertTrue(RetryPolicy.recoverable(522)); XCTAssertTrue(RetryPolicy.recoverable(429)); XCTAssertFalse(RetryPolicy.recoverable(403)); XCTAssertEqual(RetryPolicy.delay(attempt: 0,retryAfter:"120"),120); XCTAssertEqual(RetryPolicy.delay(attempt: 3,retryAfter:nil),8) }
    func testDiscovery() { let d = ConsoleInfo.parse("HTTP/1.1 200 OK\r\nhost-type:PS5\r\nhost-id:ABC\r\nhost-name:Test PS5\r\nsystem-version:1234\r\n"); XCTAssertEqual(d?.hostID,"ABC"); XCTAssertNil(ConsoleInfo.parse("invalid")) }
    func testEncryptAndResignSeparate() throws { let b = try WorkerClient.multipart(operation:.encrypt,account:"0123456789abcdef",filename:"a.zip",input:Data([1]),boundary:"TEST"); let s = String(decoding:b,as:UTF8.self); XCTAssertTrue(s.contains("\r\n\r\nencrypt\r\n")); XCTAssertFalse(s.contains("resign")); XCTAssertTrue(s.contains("name=\"account_id\"")); XCTAssertThrowsError(try WorkerClient.multipart(operation:.resign,account:"bad",filename:"x",input:Data([1]),boundary:"TEST")) }
    func testDecryptFields() throws { let s = String(decoding:try WorkerClient.multipart(operation:.decrypt,account:"",filename:"a\r\n.zip",input:Data([1]),boundary:"TEST"),as:UTF8.self); XCTAssertTrue(s.contains("include_sce_sys")); XCTAssertFalse(s.contains("account_id")); XCTAssertFalse(s.contains("a\r\n.zip")) }

    func testOpaqueJobIdentifiers() throws {
        for id in ["0123456789ab","job_abc-123","0123456789abcdef0123456789abcdef","550e8400-e29b-41d4-a716-446655440000"] {
            let data=try JSONSerialization.data(withJSONObject:["job_id":id,"job_token":"example-token"])
            XCTAssertEqual(try WorkerClient.decodeCreatedJob(data,status:201),Job(job_id:id,job_token:"example-token"))
        }
        for id in ["","..","../jobs","x/y","x?y","x#y","x%2fy","x\nz",String(repeating:"a",count:129)] {
            XCTAssertFalse(WorkerClient.validJob(id))
        }
    }
    func testSubmissionResponseDiagnostics() throws {
        let noToken=Data(#"{"job_id":"123abc","job_token":null}"#.utf8)
        XCTAssertEqual(try WorkerClient.decodeCreatedJob(noToken,status:200),Job(job_id:"123abc",job_token:nil))
        let invalid=[Data("not JSON".utf8),Data(#"{"job_id":123}"#.utf8),Data(#"{"job_id":"../x"}"#.utf8),Data(#"{"job_id":"abc","job_token":42}"#.utf8)]
        for data in invalid {
            XCTAssertThrowsError(try WorkerClient.decodeCreatedJob(data,status:201)) { error in
                XCTAssertTrue(error.localizedDescription.contains("HTTP 201"))
            }
        }
    }
}

final class SourceDiscoveryFilterTests:XCTestCase {
    func testTransferSourcesAreNotConsoles() {
        func packet(_ id:String,_ name:String)->String {
            "HTTP/1.1 200 OK\r\nhost-type:PS5\r\nhost-id:\(id)\r\nhost-name:\(name)\r\nsystem-version:14230000\r\n"
        }
        XCTAssertNil(ConsoleInfo.parse(packet("020000000001","GarlicTransfer")))
        XCTAssertNil(ConsoleInfo.parse(packet("02:00:00:00:00:01","Custom source")))
        XCTAssertNil(ConsoleInfo.parse(packet("aabbccddeeff","GarlicTransfers IOS")))
        XCTAssertNil(ConsoleInfo.parse(packet("aabbccddeeff","GarlicTransfer Pairing")))
        XCTAssertEqual(ConsoleInfo.parse(packet("aabbccddeeff","PS5 PRO"))?.name,"PS5 PRO")
        XCTAssertEqual(ConsoleInfo.parse(packet("aabbccddeeff","Living Room"))?.name,"Living Room")
    }
}
