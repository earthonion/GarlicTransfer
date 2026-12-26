import Foundation

/// TCP boundaries are not log boundaries. Keep only complete, bounded lines
/// and discard an oversized line through its newline rather than exposing fragments.
public struct WorkerLogFramer:Sendable {
    private var pending:[UInt8]=[]
    private var dropping=false
    public init(){}
    public mutating func append(_ data:Data)->[String] {
        var lines:[String]=[]
        for byte in data {
            if byte==10 {
                if !dropping {
                    if pending.last==13 {pending.removeLast()}
                    let line=String(decoding:pending,as:UTF8.self)
                    if !line.isEmpty {lines.append(line)}
                }
                pending.removeAll(keepingCapacity:true)
                dropping=false
            } else if !dropping {
                if pending.count<4096 || (pending.count==4096 && byte==13) {pending.append(byte)}
                else {pending.removeAll(keepingCapacity:true);dropping=true}
            }
        }
        return lines
    }
}
