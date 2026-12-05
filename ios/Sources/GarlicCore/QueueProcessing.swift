import Foundation

public enum QueueProcessingMode:String,CaseIterable,Sendable {
    case standard="Standard",fast="Fast"
    public var jobLimit:Int {self == .fast ? 2 : 1}
    public static func accountDefault(priority:Bool)->Self {priority ? .fast : .standard}
    public static func preferred(priority:Bool,manual:Self?)->Self {manual ?? accountDefault(priority:priority)}
}

/// Prefer already accepted jobs, and never add new work above the selected
/// window size. Submissions within a window are serialized.
public enum QueueWindow {
    /// Fill only open slots, including accepted jobs that are not currently
    /// being polled. Never submit another POST while one is in flight.
    public static func next<ID:Hashable>(known:[ID],pending:[ID],active:Set<ID>,submitting:ID?,limit:Int,allowNew:Bool=true)->ID? {
        let capacity=max(1,min(2,limit))
        guard active.count+(submitting == nil ? 0 : 1)<capacity else{return nil}
        if let id=known.first(where:{!active.contains($0) && $0 != submitting}) {return id}
        guard allowNew,submitting==nil,Set(known).count<capacity else{return nil}
        return pending.first(where:{!active.contains($0) && !known.contains($0)})
    }
    public static func select<ID:Hashable>(known:[ID],pending:[ID],limit:Int)->[ID] {
        var seen=Set<ID>()
        return Array((known+pending).filter{seen.insert($0).inserted}.prefix(max(1,min(2,limit))))
    }
}

/// Only a confirmed HTTP 429 is eligible for a delayed submission retry.
public struct WorkerSubmissionRateLimit:LocalizedError,Sendable {
    public let retryAfter:TimeInterval
    public init(header:String?,now:Date=Date()) {
        retryAfter=RetryPolicy.delay(attempt:0,retryAfter:header ?? "60",now:now)
    }
    public var errorDescription:String? {
        "GarlicSaves job rate limit reached. Wait before resuming. Accepted jobs are preserved."
    }
}

public struct AdaptiveQueuePolicy:Sendable {
    public private(set) var limit:Int
    public private(set) var gatewayFailures=0
    public private(set) var rateLimits=0
    public init(mode:QueueProcessingMode) {limit=mode.jobLimit}
    public mutating func noteGateway(_ status:Int)->Bool {
        guard [502,503,504].contains(status) else{return false}
        gatewayFailures+=1
        if gatewayFailures>=2 && limit>1 {limit=1;return true}
        return false
    }
    public mutating func noteRateLimit()->Bool {
        rateLimits+=1;limit=1
        return rateLimits==1
    }
}

public enum QueueRecovery {
    public static func isUnconfirmed(phase:String,hasJob:Bool)->Bool {
        phase=="submitting" && !hasJob
    }
    public static func blocksNewSubmissions(phase:String,hasJob:Bool)->Bool {
        isUnconfirmed(phase:phase,hasJob:hasJob) || phase=="failed"
    }
    public static func canRemoveLocally(phase:String,hasOutput:Bool,hasDependents:Bool)->Bool {
        ["pending","known","submitting","failed","local-interrupted"].contains(phase) && !hasOutput && !hasDependents
    }
}
