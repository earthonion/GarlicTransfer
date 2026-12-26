import XCTest
@testable import GarlicCore
final class WorkerTests: XCTestCase {
    func testHostedDownloadQueueWindowIsBoundedAndNeverShrinks()throws {
        func status(_ value:String,_ position:Int?,_ total:Int?)throws->JobStatus {
            var json:[String:Any]=["status":value]
            if let position {json["queue_position"]=position}
            if let total {json["queue_total"]=total}
            return try JSONDecoder().decode(JobStatus.self,from:JSONSerialization.data(withJSONObject:json))
        }
        let base=ContinuousClock.now
        var window=DownloadOracleQueueWindow(base:base)
        for (value,position,total):(String,Int?,Int?) in [
            ("queued",1,1000),("queued",24,100),("queued",nil,100),
            ("queued",50,nil),("queued",50,49),("queued",0,0),
            ("running",100,100),("queued",-1,100)
        ] {
            XCTAssertFalse(window.observe(try status(value,position,total)))
            XCTAssertEqual(window.deadline,base)
        }
        XCTAssertTrue(window.observe(try status("queued",25,100)))
        XCTAssertEqual(window.deadline,base.advanced(by:.seconds(300)))
        XCTAssertFalse(window.observe(try status("queued",25,100)))
        XCTAssertFalse(window.observe(try status("queued",1,100)))
        XCTAssertEqual(window.deadline,base.advanced(by:.seconds(300)))
        XCTAssertTrue(window.observe(try status("queued",50,100)))
        XCTAssertEqual(window.deadline,base.advanced(by:.seconds(600)))
        XCTAssertFalse(window.observe(try status("queued",Int.max,Int.max)))
        XCTAssertFalse(window.observe(try status("running",0,0)))
        XCTAssertEqual(window.deadline,base.advanced(by:.seconds(600)))
    }
    func testDownloadOracleDeadlinesSeparateQueueAndSocketCompletion() {
        let started=Date(timeIntervalSince1970:1000),hello=started.addingTimeInterval(8)
        let remote=WorkerClient()
        let local=WorkerClient(localDeriver:{_,_,_ in throw WorkerError.expired})
        let remoteEnd=remote.downloadKeyDeadline(startedAt:started,helloReceivedAt:hello)
        let localEnd=local.downloadKeyDeadline(startedAt:started,helloReceivedAt:hello)
        XCTAssertEqual(remoteEnd,hello.addingTimeInterval(600))
        XCTAssertEqual(localEnd,started.addingTimeInterval(180))
        let received=remoteEnd.addingTimeInterval(-1)
        XCTAssertEqual(remote.downloadHandshakeCompletionDeadline(keyDeadline:remoteEnd,keysReceivedAt:received),received.addingTimeInterval(30))
        XCTAssertEqual(local.downloadHandshakeCompletionDeadline(keyDeadline:localEnd,keysReceivedAt:hello),localEnd)
    }
    func testServerRetryWindowDoesNotTruncateLongCooldowns()throws {
        let now=Date(timeIntervalSince1970:0),deadline=now.addingTimeInterval(1800)
        let delay=RetryPolicy.delay(attempt:0,retryAfter:"Thu, 01 Jan 1970 00:05:00 GMT",now:now)
        XCTAssertEqual(delay,300)
        let eligible=now.addingTimeInterval(delay)
        XCTAssertThrowsError(try RetryPolicy.activeWait(until:eligible,deadline:deadline,now:now))
        XCTAssertEqual(try RetryPolicy.activeWait(until:eligible,deadline:deadline,now:now.addingTimeInterval(190)),110)
        XCTAssertEqual(try RetryPolicy.activeWait(until:eligible,deadline:deadline,now:now.addingTimeInterval(301)),0)
        let huge=RetryPolicy.delay(attempt:0,retryAfter:String(repeating:"9",count:500),now:now)
        XCTAssertTrue(huge.isFinite)
        XCTAssertEqual(huge,RetryPolicy.maxServerRetryAfter)
        XCTAssertThrowsError(try RetryPolicy.activeWait(until:now.addingTimeInterval(huge),deadline:deadline,now:now))
    }
    func testServerRetryHeaderIsBounded() {
        let now=Date(timeIntervalSince1970:0)
        XCTAssertEqual(RetryPolicy.maxServerRetryAfter,86400)
        XCTAssertEqual(RetryPolicy.delay(attempt:0,retryAfter:"60",now:now),60)
        XCTAssertEqual(RetryPolicy.delay(attempt:0,retryAfter:"86400",now:now),86400)
        XCTAssertEqual(RetryPolicy.delay(attempt:0,retryAfter:"2592000",now:now),RetryPolicy.maxServerRetryAfter)
        XCTAssertEqual(RetryPolicy.delay(attempt:0,retryAfter:"1798360837",now:now),RetryPolicy.maxServerRetryAfter)
        XCTAssertEqual(RetryPolicy.delay(attempt:0,retryAfter:String(repeating:"9",count:500),now:now),RetryPolicy.maxServerRetryAfter)
        XCTAssertEqual(RetryPolicy.delay(attempt:0,retryAfter:"Thu, 02 Jan 2031 00:00:00 GMT",now:now),RetryPolicy.maxServerRetryAfter)
        XCTAssertEqual(RetryPolicy.delay(attempt:0,retryAfter:"soon",now:now),1)
    }
    func testWorkerResultLimitChecksReportedAndActualBytes() {
        let limit=Int64(1024*1024*1024)
        XCTAssertTrue(WorkerClient.resultFitsLimit(written:limit,expected:-1))
        XCTAssertTrue(WorkerClient.resultFitsLimit(written:limit,expected:limit))
        XCTAssertFalse(WorkerClient.resultFitsLimit(written:0,expected:limit+1))
        XCTAssertFalse(WorkerClient.resultFitsLimit(written:limit+1,expected:-1))
    }
    func testWorkerInputLimit() throws {
        XCTAssertEqual(WorkerClient.maxInput, 80 * 1024 * 1024)
        XCTAssertEqual(WorkerClient.maxRemoteInput, 1024 * 1024 * 1024)
        XCTAssertThrowsError(try WorkerClient.multipart(operation:.decrypt,account:"",filename:"empty",input:Data(),boundary:"TEST"))
        XCTAssertThrowsError(try WorkerClient.multipart(operation:.decrypt,account:"",filename:"oversized",input:Data(count:WorkerClient.maxInput+1),boundary:"TEST"))
        let body = try WorkerClient.multipart(operation:.decrypt,account:"",filename:"at-limit",input:Data(count:WorkerClient.maxInput),boundary:"TEST")
        XCTAssertGreaterThan(body.count, WorkerClient.maxInput)
    }
    func testMemoryBudgetAndChunkedBody()throws {
        let mib=1024*1024
        XCTAssertEqual(SaveInputBudget.bufferedLimit(ceiling:128*mib,available:64*mib),0)
        XCTAssertEqual(SaveInputBudget.bufferedLimit(ceiling:128*mib,available:576*mib),64*mib)
        XCTAssertEqual(SaveInputBudget.bufferedLimit(ceiling:128*mib,available:2048*mib),128*mib)
        let id="550e8400-e29b-41d4-a716-446655440000"
        let body=try WorkerClient.chunkedJobBody(operation:.encrypt,account:"0123456789abcdef",uploadID:id,boundary:"TEST")
        let text=String(decoding:body,as:UTF8.self)
        XCTAssertTrue(text.contains("name=\"upload_ids\"\r\n\r\n[\"\(id)\"]"))
        XCTAssertTrue(text.contains("name=\"account_id\""))
        XCTAssertFalse(text.contains("name=\"files\""))
        XCTAssertThrowsError(try WorkerClient.chunkedJobBody(operation:.decrypt,account:"",uploadID:"../bad",boundary:"TEST"))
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
