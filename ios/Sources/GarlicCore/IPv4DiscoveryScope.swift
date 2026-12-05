import Foundation

public enum IPv4DiscoveryScope {
    public static func parse(_ value: String) -> UInt32? {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var result: UInt32 = 0
        for part in parts {
            guard !part.isEmpty, part.utf8.allSatisfy({ (48...57).contains($0) }), let n = UInt8(part) else { return nil }
            result = (result << 8) | UInt32(n)
        }
        return result
    }
    public static func text(_ value: UInt32) -> String {
        [24,16,8,0].map { String((value >> $0) & 255) }.joined(separator: ".")
    }
    public static func isPrivate(_ ip: UInt32) -> Bool {
        (ip & 0xff000000) == 0x0a000000 || (ip & 0xfff00000) == 0xac100000 ||
        (ip & 0xffff0000) == 0xc0a80000 || (ip & 0xffff0000) == 0xa9fe0000
    }
    public static func allowed(_ target: UInt32, local: UInt32, mask: UInt32) -> Bool {
        let inverse = ~mask
        guard inverse >= 3, (inverse & (inverse &+ 1)) == 0, isPrivate(local), isPrivate(target) else { return false }
        let network = local & mask
        return target != local && target & mask == network && target != network && target != (network | inverse)
    }
    public static func targets(local: UInt32, mask: UInt32, preferred: UInt32? = nil) -> [UInt32] {
        guard isPrivate(local) else { return [] }
        let narrowMask = max(mask, 0xffffff00)
        let start = local & narrowMask
        let end = start | ~narrowMask
        guard end > start + 1 else { return [] }
        var values = ((start + 1)..<end).filter { allowed($0, local: local, mask: mask) }
        if let preferred, allowed(preferred, local: local, mask: mask) {
            values.removeAll { $0 == preferred }
            if values.count >= 254 { values.removeLast() }
            values.insert(preferred, at: 0)
        }
        return values
    }

    // Include the rest of a typical /22 home subnet, while keeping the
    // scan bounded and prioritizing the previously verified console IP.
    public static func expandedTargets(local:UInt32,mask:UInt32,preferred:UInt32?=nil)->[UInt32] {
        guard isPrivate(local) else{return []}
        let inverse = ~mask
        guard inverse>=3,(inverse & (inverse &+ 1))==0 else{return []}
        let narrowMask=max(mask,0xfffffc00)
        let start=local & narrowMask, end=start | ~narrowMask
        var result:[UInt32]=[]
        if let preferred,allowed(preferred,local:local,mask:mask) {result.append(preferred)}
        for ip in targets(local:local,mask:mask,preferred:nil) where !result.contains(ip) {result.append(ip)}
        var seen=Set(result)
        for ip in (start+1)..<end where result.count<1022 {
            if allowed(ip,local:local,mask:mask),seen.insert(ip).inserted {result.append(ip)}
        }
        return result
    }
}
