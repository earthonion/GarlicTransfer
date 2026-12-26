import XCTest
@testable import GarlicCore

final class QueueWindowTests:XCTestCase {
    func testCompletedBatchProgressDoesNotReset() {
        let completed=QueueBatchProgress(phases:Array(repeating:"done",count:66))
        XCTAssertEqual(completed.done,66)
        XCTAssertEqual(completed.total,66)
        XCTAssertTrue(completed.isComplete)
        let newBatch=QueueBatchProgress(phases:["pending","pending"])
        XCTAssertEqual(newBatch.done,0)
        XCTAssertEqual(newBatch.total,2)
        XCTAssertFalse(newBatch.isComplete)
        let interrupted=QueueBatchProgress(phases:["done","known","failed"])
        XCTAssertEqual(interrupted.done,1)
        XCTAssertEqual(interrupted.total,3)
        XCTAssertFalse(interrupted.isComplete)
        let empty=QueueBatchProgress(phases:[])
        XCTAssertEqual(empty.total,0)
        XCTAssertFalse(empty.isComplete)
    }

    func testCompletedActivityDismissalIdentity() {
        let batch=UUID(),last=UUID(),next=UUID()
        let complete=QueueBatchProgress(phases:["done","done"])
        XCTAssertEqual(complete.completedDisplayID(batchID:batch,lastItemID:last),batch)
        XCTAssertEqual(complete.completedDisplayID(batchID:nil,lastItemID:last),last)
        XCTAssertNotEqual(complete.completedDisplayID(batchID:next,lastItemID:last),batch)
        for phases in [[],["pending"],["done","known"],["failed"]] {
            XCTAssertNil(QueueBatchProgress(phases:phases).completedDisplayID(batchID:batch,lastItemID:last))
        }
        XCTAssertFalse(QueueRecovery.canRemoveLocally(phase:"done",hasOutput:true,hasDependents:true))
    }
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
    func testRetryRequiresConfirmedFailure() {
        XCTAssertTrue(QueueRecovery.canRetryFailed(phase:"failed",hasJob:true,hasOutput:false))
        XCTAssertFalse(QueueRecovery.canRetryFailed(phase:"failed",hasJob:false,hasOutput:false))
        XCTAssertFalse(QueueRecovery.canRetryFailed(phase:"failed",hasJob:true,hasOutput:true))
        for phase in ["known","submitting","pending","local-interrupted","done"] {
            XCTAssertFalse(QueueRecovery.canRetryFailed(phase:phase,hasJob:true,hasOutput:false))
        }
    }
    func testIndependentEncryptionGroups() {
        let account="0000000000000001",other="0000000000000002"
        let ids=(0..<23).map{_ in UUID()}
        var entries=ids.prefix(21).map{EncryptionQueueGrouping.Entry(id:$0,account:account)}
        entries.append(.init(id:ids[21],account:other))
        entries.append(.init(id:ids[22],account:"invalid"))
        entries.append(entries[0])
        XCTAssertEqual(EncryptionQueueGrouping.groups(entries),[Array(ids.prefix(20)),[ids[20]],[ids[21]],[ids[22]]])
    }
    func testWorkerQueueLabels()throws {
        func label(_ json:String)throws->String {
            try JSONDecoder().decode(JobStatus.self,from:Data(json.utf8)).progressLabel
        }
        XCTAssertEqual(try label(#"{"status":"running","queue_position":0,"queue_total":0}"#),"Processing…")
        XCTAssertEqual(try label(#"{"status":"queued","queue_position":0,"queue_total":0}"#),"Queued · waiting for worker")
        XCTAssertEqual(try label(#"{"status":"queued","queue_position":3,"queue_total":9}"#),"Queued 3 of 9")
        XCTAssertEqual(try label(#"{"status":"queued","queue_position":3}"#),"Queued · waiting for worker")
        XCTAssertEqual(try label(#"{"status":"running","queue_position":3,"queue_total":9}"#),"Processing…")
    }
    func testRateLimitDelay() {
        XCTAssertEqual(WorkerSubmissionRateLimit(header:"90").retryAfter,90)
        XCTAssertEqual(WorkerSubmissionRateLimit(header:nil).retryAfter,60)
        XCTAssertEqual(WorkerSubmissionRateLimit(header:"0").retryAfter,1)
        XCTAssertEqual(WorkerSubmissionRateLimit(header:"86400").retryAfter,86400)
        XCTAssertEqual(WorkerSubmissionRateLimit(header:"999999999999").retryAfter,RetryPolicy.maxServerRetryAfter)
    }
}
