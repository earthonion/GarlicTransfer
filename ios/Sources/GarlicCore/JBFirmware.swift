import Foundation

public struct JBFirmware:Comparable,Sendable,CustomStringConvertible {
    public static let defaultLimit="13.60"
    public let major:Int
    public let minor:Int
    public var description:String { "\(major)."+String(format:"%02d",minor) }
    public init?(_ raw:String) {
        let value=raw.trimmingCharacters(in:.whitespacesAndNewlines)
        let parts:[String]
        if value.utf8.count==8,value.utf8.allSatisfy({(48...57).contains($0)}) {
            parts=[String(value.prefix(2)),String(value.dropFirst(2).prefix(2))]
        } else {
            parts=value.components(separatedBy:".")
        }
        guard parts.count==2,!parts[0].isEmpty,parts[1].utf8.count==2,
              parts.allSatisfy({$0.utf8.allSatisfy{(48...57).contains($0)}}),
              let major=Int(parts[0]),major>0,let minor=Int(parts[1]),(0...99).contains(minor) else{return nil}
        self.major=major;self.minor=minor
    }
    public static func <(lhs:Self,rhs:Self)->Bool {
        lhs.major==rhs.major ? lhs.minor<rhs.minor : lhs.major<rhs.major
    }
    public static func limit(_ raw:String)->Self? {
        guard raw.contains(".") else{return nil}
        return Self(raw)
    }
    public static func eligible(_ raw:String,limit:String)->Bool {
        guard let firmware=Self(raw),let maximum=Self.limit(limit) else{return false}
        return firmware<=maximum
    }
}
