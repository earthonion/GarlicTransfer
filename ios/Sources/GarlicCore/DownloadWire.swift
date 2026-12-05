import Foundation

public enum DownloadWire {
    public static func le32(_ n:UInt32)->Data { Data((0..<4).map{UInt8(truncatingIfNeeded:n >> (8*$0))}) }
    public static func le16(_ n:UInt16)->Data { Data([UInt8(truncatingIfNeeded:n),UInt8(truncatingIfNeeded:n>>8)]) }
    public static func read32(_ d:Data,_ p:Int)->UInt32? {
        guard p>=0,p<=d.count-4 else {return nil}
        let b=Array(d.dropFirst(p).prefix(4))
        return UInt32(b[0]) | UInt32(b[1])<<8 | UInt32(b[2])<<16 | UInt32(b[3])<<24
    }
    public static func version(_ firmware:String)throws->UInt16 {
        guard firmware.utf8.count==8,PairingWire.hexBytes(firmware) != nil,let value=UInt16(firmware.prefix(2)+"0",radix:16) else {throw WorkerError.invalid("Invalid console firmware")}
        return value
    }
    public static func powerBody(approval:Data,hostID:String,firmware:String,hardware:UInt32)throws->Data {
        guard approval.count==32,let host=PairingWire.hexBytes(hostID),host.count==6,firmware.utf8.count==8,let version=UInt32(firmware,radix:16),[1,2,3].contains(hardware) else {throw WorkerError.invalid("Invalid saved console approval or firmware")}
        // Only the non-identity tail of the desktop request template is used.
        guard let tail=PairingWire.hexBytes("00002c0100000200000082020000010000006e70000000000000000000000000000000000000070060130100000007006013") else {throw WorkerError.invalid("Invalid power template")}
        var b=approval;b.append(host);b.append(tail)
        guard b.count==88 else {throw WorkerError.invalid("Invalid power request length")}
        b.replaceSubrange(44..<48,with:le32(hardware))
        if version>=0x14220000 {b.replaceSubrange(48..<52,with:le32(0x284))}
        b.replaceSubrange(76..<80,with:le32(version));b.replaceSubrange(84..<88,with:le32(version))
        return b
    }
    public static func request(_ cmd:UInt8,sub:UInt8,version:UInt16,size:Int)->Data {
        var b=Data([cmd,sub]);b.append(le16(version));b.append(le32(0));b.append(PairingWire.le64(UInt64(size)));return b
    }
    public static func response(_ d:Data,cmd:UInt8,sub:UInt8,limit:Int)throws->(UInt32,Int) {
        let b=Array(d)
        guard b.count==16,b[0]==cmd,b[1]==sub,let result=read32(d,4),let size=PairingWire.read64(d,8),size<=UInt64(limit) else {throw WorkerError.invalid("Invalid transfer response header or size")}
        return (result,Int(size))
    }
    public struct FileRecord:Sendable {
        public let final:Bool
        public let path:String
        public let name:String
        public let size:UInt64
    }
    public static func fileRecord(_ d:Data,entry:UInt32)throws->FileRecord {
        guard d.count==1304,read32(d,0)==0x35504647,read32(d,4)==entry else {throw WorkerError.invalid("Invalid file transfer header")}
        let b=Array(d)
        if b[274] != 0 {return FileRecord(final:true,path:"",name:"",size:0)}
        guard let size=PairingWire.read64(d,240),let path=String(bytes:b[276..<1300].prefix(while:{$0 != 0}),encoding:.utf8),
            path.hasPrefix("/user/home/"),path.contains("/savedata_prospero/"),!path.contains("\\") else {throw WorkerError.invalid("Unexpected non-PS5-save payload path")}
        let parts=path.split(separator:"/",omittingEmptySubsequences:false)
        guard parts.count>=7,!parts.dropFirst().contains(where:{$0.isEmpty || $0=="." || $0==".." || $0.utf8.contains(where:{$0<32 || $0==127})}),
            let leaf=parts.last,leaf.utf8.count<=240 else {throw WorkerError.invalid("Unsafe save filename")}
        return FileRecord(final:false,path:path,name:String(leaf),size:size)
    }
}
