import Foundation

/// Monotonic elapsed time and actual received payload bytes, not network link speed.
public struct TransferEstimate:Sendable {
    public let mibPerSecond:Double?
    public let secondsRemaining:Int?
    public init(received:UInt64,expected:UInt64,elapsed:Double) {
        guard elapsed.isFinite,elapsed>=0.05,received>0 else {
            mibPerSecond=nil;secondsRemaining=nil;return
        }
        let speed=Double(received)/elapsed
        guard speed.isFinite,speed>0 else{mibPerSecond=nil;secondsRemaining=nil;return}
        mibPerSecond=speed/1048576
        let remaining=expected>received ? expected-received : 0
        let seconds=ceil(Double(remaining)/speed)
        secondsRemaining=seconds.isFinite && seconds<Double(Int.max) ? Int(seconds) : nil
    }
}
