import XCTest
@testable import GarlicCore

final class QueueWindowTests:XCTestCase {
    func testLimitsAndKnownFirst() {
        XCTAssertEqual(QueueWindow.select(known:[3],pending:[1,2],limit:2),[3,1])
        XCTAssertEqual(QueueWindow.select(known:[3,4],pending:[1,2],limit:1),[3])
        XCTAssertEqual(QueueWindow.select(known:[3,4],pending:[1,2],limit:2),[3,4])
        XCTAssertEqual(QueueWindow.select(known:[3],pending:[3,1,2],limit:10),[3,1])
        XCTAssertEqual(QueueWindow.select(known:[Int](),pending:[],limit:2),[])
        XCTAssertEqual(QueueProcessingMode.fast.jobLimit,2)
        XCTAssertEqual(QueueProcessingMode.standard.jobLimit,1)
    }
    func testRollingSlotRefill() {
        XCTAssertNil(QueueWindow.next(known:[1,2],pending:[3,4],active:Set([1,2]),submitting:nil,limit:2))
        XCTAssertEqual(QueueWindow.next(known:[2],pending:[3,4],active:Set([2]),submitting:nil,limit:2),3)
        XCTAssertNil(QueueWindow.next(known:[2],pending:[3,4],active:Set([2]),submitting:3,limit:2))
        XCTAssertNil(QueueWindow.next(known:[2],pending:[3,4],active:Set([2]),submitting:nil,limit:1))
        XCTAssertEqual(QueueWindow.next(known:[2],pending:[3,4],active:Set<Int>(),submitting:nil,limit:1),2)
        XCTAssertNil(QueueWindow.next(known:[Int](),pending:[3,4],active:Set<Int>(),submitting:nil,limit:2,allowNew:false))
        XCTAssertNil(QueueWindow.next(known:[Int](),pending:[3,4],active:Set<Int>(),submitting:3,limit:2))
    }
    func testAdaptiveFallback() {
        var policy=AdaptiveQueuePolicy(mode:.fast)
        XCTAssertFalse(policy.noteGateway(500))
        XCTAssertFalse(policy.noteGateway(502))
        XCTAssertEqual(policy.limit,2)
        XCTAssertTrue(policy.noteGateway(504))
        XCTAssertEqual(policy.limit,1)
        XCTAssertFalse(policy.noteGateway(503))
        XCTAssertTrue(policy.noteRateLimit())
        XCTAssertFalse(policy.noteRateLimit())
    }
    func testInterruptedRecovery() {
        XCTAssertTrue(QueueRecovery.isUnconfirmed(phase:"submitting",hasJob:false))
        XCTAssertFalse(QueueRecovery.isUnconfirmed(phase:"known",hasJob:true))
        XCTAssertTrue(QueueRecovery.blocksNewSubmissions(phase:"submitting",hasJob:false))
        XCTAssertEqual(QueueWindow.next(known:[1],pending:[2],active:Set<Int>(),submitting:nil,limit:1,allowNew:false),1)
        XCTAssertNil(QueueWindow.next(known:[],pending:[2],active:Set<Int>(),submitting:nil,limit:1,allowNew:false))
        XCTAssertTrue(QueueRecovery.canRemoveLocally(phase:"submitting",hasOutput:false,hasDependents:false))
        XCTAssertTrue(QueueRecovery.canRemoveLocally(phase:"known",hasOutput:false,hasDependents:false))
        XCTAssertFalse(QueueRecovery.canRemoveLocally(phase:"done",hasOutput:true,hasDependents:false))
        XCTAssertFalse(QueueRecovery.canRemoveLocally(phase:"known",hasOutput:false,hasDependents:true))
    }
    func testRateLimitDelay() {
        XCTAssertEqual(WorkerSubmissionRateLimit(header:"90").retryAfter,90)
        XCTAssertEqual(WorkerSubmissionRateLimit(header:nil).retryAfter,60)
        XCTAssertEqual(WorkerSubmissionRateLimit(header:"0").retryAfter,1)
    }
}
