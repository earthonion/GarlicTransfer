import Foundation

public enum SupporterPreviewPlan:String,CaseIterable,Sendable {
    case monthly="Monthly · auto-renews"
    case oneTime="One-time · 30 days"
    case canceled="Monthly · renewal off"
    case unknown="Monthly · renewal unknown"
}

public struct SupporterMembership:Sendable {
    public enum Plan:Sendable {case monthly,oneTime,unknown}
    public let plan:Plan
    public let expiresAt:Date?
    public let automaticRenewal:Bool?
    public let periodStart:Date?
    public let nextRenewal:Date?
    public let confirmedActive:Bool?
    public init(plan:Plan,expiresAt:Date?,automaticRenewal:Bool?,periodStart:Date?=nil,nextRenewal:Date?=nil,confirmedActive:Bool?=nil) {
        self.plan=plan;self.expiresAt=expiresAt;self.automaticRenewal=automaticRenewal;self.periodStart=periodStart
        self.nextRenewal=nextRenewal;self.confirmedActive=confirmedActive
    }
    public func active(at now:Date)->Bool {
        if confirmedActive==false{return false}
        return expiresAt.map{$0>now} ?? (confirmedActive==true)
    }
    public func daysRemaining(at now:Date)->Int? {
        guard let expiresAt else{return nil}
        return max(0,Int(ceil(expiresAt.timeIntervalSince(now)/86400)))
    }
    public func remainingFraction(at now:Date)->Double? {
        guard let start=periodStart,let end=expiresAt,end>start else{return nil}
        return max(0,min(1,end.timeIntervalSince(now)/end.timeIntervalSince(start)))
    }
    public func expired(at now:Date)->Bool {expiresAt.map{$0<=now} ?? false}
    public var renewalLabel:String {
        if plan == .oneTime {return "Not applicable"}
        switch automaticRenewal {case true?:return "On";case false?:return "Off";case nil:return "Not verified"}
    }
    public static func preview(plan:SupporterPreviewPlan,days:Int,now:Date=Date())->Self {
        let end=now.addingTimeInterval(Double(max(0,min(30,days)))*86400)
        let start=end.addingTimeInterval(-30*86400)
        switch plan {
        case .monthly:return .init(plan:.monthly,expiresAt:end,automaticRenewal:true,periodStart:start,nextRenewal:end)
        case .oneTime:return .init(plan:.oneTime,expiresAt:end,automaticRenewal:false,periodStart:start)
        case .canceled:return .init(plan:.monthly,expiresAt:end,automaticRenewal:false,periodStart:start)
        case .unknown:return .init(plan:.monthly,expiresAt:end,automaticRenewal:nil,periodStart:start)
        }
    }
}


/// Account information returned by GET /api/v1/account for the current worker key.
/// Billing fields may be null. Never infer renewal or a period start from expiry.
public struct GarlicSavesAccount:Decodable,Sendable {
    public let username:String
    public let supporter:Bool
    public let supporter_until:String?
    public let subscription_type:String?
    public let auto_renew:Bool?
    public let next_renewal:String?

    public static func date(_ raw:String?)->Date? {
        guard let raw else{return nil}
        let formatter=ISO8601DateFormatter()
        if let parsed=formatter.date(from:raw){return parsed}
        formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
        return formatter.date(from:raw)
    }
    public func activePriority(at now:Date=Date())->Bool {
        guard supporter else{return false}
        guard let expiration=supporter_until else{return true}
        return Self.date(expiration).map{$0>now} ?? false
    }
    public func membership(at now:Date=Date())->SupporterMembership? {
        let expiry=Self.date(supporter_until)
        // Show a previous supporter only if the server supplies an actual past expiry.
        guard activePriority(at:now) || expiry.map({$0<=now})==true else{return nil}
        let type=subscription_type?.lowercased().replacingOccurrences(of:"-",with:"_").replacingOccurrences(of:" ",with:"_")
        let plan:SupporterMembership.Plan
        switch type {
        case "monthly":plan = .monthly
        case "one_time","onetime","one_off","oneoff":plan = .oneTime
        default:plan = .unknown
        }
        return .init(plan:plan,expiresAt:expiry,automaticRenewal:auto_renew,
                     nextRenewal:Self.date(next_renewal),confirmedActive:activePriority(at:now))
    }
}
