import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

public enum PairingWire {
    public static func hexBytes(_ text:String) -> Data? {
        let b=Array(text.utf8)
        guard b.count % 2==0,b.allSatisfy({(48...57).contains($0)||(65...70).contains($0)||(97...102).contains($0)}) else { return nil }
        var output=Data()
        for p in stride(from:0,to:b.count,by:2) {
            guard let value=UInt8(String(decoding:b[p..<p+2],as:UTF8.self),radix:16) else { return nil }
            output.append(value)
        }
        return output
    }
    public static func hex(_ bytes:Data) -> String { bytes.map{String(format:"%02x",Int($0))}.joined() }
    public static func le64(_ n:UInt64) -> Data { Data((0..<8).map{UInt8(truncatingIfNeeded:n >> (8*$0))}) }
    public static func read64(_ bytes:Data,_ offset:Int) -> UInt64? {
        guard offset>=0,offset<=bytes.count-8 else { return nil }
        let b=Array(bytes)
        var result:UInt64=0
        for i in 0..<8 { result |= UInt64(b[offset+i]) << (8*i) }
        return result
    }
    public static func reply(command:String,localIP:String,firmware:String) -> Data? {
        guard firmware.utf8.count==8,hexBytes(firmware) != nil,let ip=IPv4DiscoveryScope.parse(localIP) else { return nil }
        let common="HTTP/1.1 200 Ok\nhost-id:020000000001\nhost-request-port:1004\ndevice-discovery-protocol-version:00030010\n"
        if command=="SRCH" { return Data((common+"host-type:PS5\nhost-name:GarlicTransfer Pairing\nsystem-version:\(firmware.uppercased())\n").utf8) }
        if command=="LAUNCH4" {
            let mapped=String(format:"00000000000000000000ffff%08x",ip)
            return Data((common+"host-network:0\nhost-address:\(mapped)\n").utf8)
        }
        return nil
    }
    public static func recordSize(_ header:Data,sequence:UInt64) throws -> Int {
        guard header.count==24,read64(header,0)==8,read64(header,8)==sequence,
            let size=read64(header,16),size>=16,size<=0x400000,size%16==0 else { throw WorkerError.invalid("Invalid encrypted record header") }
        return Int(size)
    }
    #if canImport(CryptoKit)
    public static func sealRecord(plaintext:Data,key:Data,noncePrefix:Data,sequence:UInt64) throws -> Data {
        guard key.count==16,noncePrefix.count==4,plaintext.count<=0x3ffff0 else { throw WorkerError.invalid("Invalid outgoing record") }
        let padding=16-plaintext.count%16
        var padded=Data(plaintext)
        padded.append(Data(repeating:0,count:padding-1));padded.append(UInt8(padding))
        var header=le64(8);header.append(le64(sequence));header.append(le64(UInt64(padded.count)))
        let nonce=try AES.GCM.Nonce(data:noncePrefix+le64(sequence))
        let sealed=try AES.GCM.seal(padded,using:SymmetricKey(data:key),nonce:nonce,authenticating:header)
        header.append(sealed.ciphertext);header.append(sealed.tag)
        return header
    }
    public static func openRecord(header:Data,encrypted:Data,key:Data,noncePrefix:Data,sequence:UInt64) throws -> Data {
        let size=try recordSize(header,sequence:sequence)
        guard key.count==16,noncePrefix.count==4,encrypted.count==size+16 else { throw WorkerError.invalid("Invalid encrypted record length") }
        // Construct a contiguous combined box rather than passing nonzero-index Data slices.
        var combined = Data()
        combined.reserveCapacity(12 + encrypted.count)
        combined.append(noncePrefix)
        combined.append(le64(sequence))
        combined.append(encrypted)
        let box = try AES.GCM.SealedBox(combined: combined)
        let plain=try AES.GCM.open(box,using:SymmetricKey(data:key),authenticating:header)
        guard let pad=plain.last,pad>=1,pad<=16,Int(pad)<=plain.count else { throw WorkerError.invalid("Invalid record padding") }
        return Data(plain.dropLast(Int(pad)))
    }
    #endif
    public static func validatePower(header:Data) throws {
        guard header.count==16,header.first==0x91,read64(header,8)==88 else { throw WorkerError.invalid("Expected PS5 Data Transfer approval request") }
    }
    public static func prefix(body:Data,hostID:String) throws -> Data {
        guard body.count==88,let host=hexBytes(hostID),host.count==6,Data(body.dropFirst(32).prefix(6))==host else { throw WorkerError.invalid("Approval does not match selected console") }
        return Data(body.prefix(32))
    }
}
