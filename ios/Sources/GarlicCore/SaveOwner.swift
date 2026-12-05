import Foundation
#if canImport(Compression)
import Compression
#endif

public enum SaveOwner {
    private static func invalid() -> WorkerError { .invalid("Invalid or unsupported save ownership metadata") }
    private static func u16(_ b: [UInt8],_ p:Int) throws -> Int {
        guard p >= 0,p <= b.count-2 else { throw invalid() }
        return Int(b[p]) | Int(b[p+1]) << 8
    }
    private static func u32(_ b:[UInt8],_ p:Int) throws -> Int {
        let lo = try u16(b,p), hi = try u16(b,p+2)
        return lo | hi << 16
    }
    public static func fromSFO(_ data:Data) throws -> String {
        let b = Array(data)
        guard b.count >= 20,b.count <= 32768,Array(b.prefix(4)) == [0,80,83,70],try u32(b,4) == 0x101 else { throw invalid() }
        let keys = try u32(b,8), values = try u32(b,12), count = try u32(b,16)
        guard count > 0,count <= (b.count-20)/16, keys >= 20+count*16, keys < values, values <= b.count else { throw invalid() }
        var names = Set<String>(), ranges:[Range<Int>] = [], owner:String?
        for i in 0..<count {
            let p = 20+i*16, k = keys + (try u16(b,p)), length = try u32(b,p+4), capacity = try u32(b,p+8), start = values + (try u32(b,p+12))
            guard k < values, let end = b[k..<values].firstIndex(of:0), end > k,
                let name = String(bytes:b[k..<end],encoding:.ascii), names.insert(name).inserted,
                length <= capacity,start <= b.count,capacity <= b.count-start else { throw invalid() }
            let range = start..<(start+capacity)
            guard !ranges.contains(where: { $0.overlaps(range) }) else { throw invalid() }
            if capacity > 0 { ranges.append(range) }
            if name == "ACCOUNT_ID" {
                guard length == 8 else { throw invalid() }
                owner = b[start..<start+8].map { String(format:"%02x",Int($0)) }.joined()
            }
        }
        guard let owner, owner != "0000000000000000" else { throw invalid() }
        return owner
    }
    private static func crc32(_ bytes:[UInt8]) -> UInt32 {
        var crc:UInt32 = 0xffffffff
        for byte in bytes {
            crc ^= UInt32(byte)
            for _ in 0..<8 { crc = (crc >> 1) ^ ((crc & 1) == 1 ? 0xedb88320 : 0) }
        }
        return ~crc
    }
    private static func expand(_ payload:[UInt8],method:Int,size:Int,limit:Int = 32768) throws -> [UInt8] {
        guard size >= 0,size <= limit else { throw invalid() }
        if method == 0 { guard payload.count == size else { throw invalid() }; return payload }
        guard method == 8,!payload.isEmpty,size > 0 else { throw invalid() }
        #if canImport(Compression)
        var output = [UInt8](repeating:0,count:size+1)
        let decoded = output.withUnsafeMutableBufferPointer { dst in
            payload.withUnsafeBufferPointer { src in
                compression_decode_buffer(dst.baseAddress!,dst.count,src.baseAddress!,src.count,nil,COMPRESSION_ZLIB)
            }
        }
        guard decoded == size else { throw invalid() }
        return Array(output.prefix(size))
        #else
        throw invalid()
        #endif
    }
    // Read metadata only; never extract paths to the filesystem.
    public static func fromZIP(_ data:Data) throws -> String? {
        guard data.count >= 22,data.count <= 128*1024*1024 else { throw invalid() }
        let b = Array(data)
        var eocd:Int?
        for p in stride(from:b.count-22,through:max(0,b.count-65557),by:-1) {
            if try u32(b,p) == 0x06054b50, p+22+(try u16(b,p+20)) == b.count { eocd = p; break }
        }
        guard let e = eocd,try u16(b,e+4) == 0,try u16(b,e+6) == 0 else { throw invalid() }
        let count = try u16(b,e+10), directorySize = try u32(b,e+12), offset = try u32(b,e+16)
        guard count == (try u16(b,e+8)),count < 65535,count <= 10000,offset <= e,directorySize == e-offset else { throw invalid() }
        var pos = offset, owners = Set<String>(), paths = Set<String>(), found = 0
        for _ in 0..<count {
            guard pos <= e-46,try u32(b,pos) == 0x02014b50 else { throw invalid() }
            let flags = try u16(b,pos+8), method = try u16(b,pos+10), checksum = try u32(b,pos+16), packed = try u32(b,pos+20), size = try u32(b,pos+24)
            let n = try u16(b,pos+28), extra = try u16(b,pos+30), comment = try u16(b,pos+32), disk = try u16(b,pos+34), local = try u32(b,pos+42)
            let next = pos+46+n+extra+comment
            guard next <= e,disk == 0 else { throw invalid() }
            let nameBytes = Array(b[pos+46..<pos+46+n])
            pos = next
            guard let name = String(bytes:nameBytes,encoding:.utf8) else { continue }
            let parts = name.split(separator:"/",omittingEmptySubsequences:false)
            guard parts.count >= 2,parts.suffix(2).map(String.init) == ["sce_sys","param.sfo"] else { continue }
            guard !parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }), !name.contains("\\"),
                paths.insert(name).inserted,flags & 0x41 == 0,packed <= 65536,
                local <= offset-30,try u32(b,local) == 0x04034b50,
                try u16(b,local+6) == flags,try u16(b,local+8) == method else { throw invalid() }
            let ln = try u16(b,local+26), le = try u16(b,local+28)
            let start = local+30+ln+le
            guard start <= offset,packed <= offset-start,ln == n,Array(b[local+30..<local+30+ln]) == nameBytes else { throw invalid() }
            let bytes = try expand(Array(b[start..<start+packed]),method:method,size:size)
            guard crc32(bytes) == UInt32(checksum) else { throw invalid() }
            owners.insert(try fromSFO(Data(bytes))); found += 1
            guard found <= 128,owners.count == 1 else { throw WorkerError.invalid("Decrypted result contains conflicting account IDs") }
        }
        guard pos == e else { throw invalid() }
        return owners.first
    }

    public struct HandoffEntry: Sendable {
        public let name: String
        public let bytes: Data
        public init(name:String,bytes:Data) { self.name=name; self.bytes=bytes }
    }
    private struct Entry {
        let name:String
        let flags:Int
        let method:Int
        let checksum:UInt32
        let packed:Int
        let size:Int
        let local:Int
        let directory:Bool
    }
    private static func handoffEntries(_ b:[UInt8]) throws -> ([Entry],Int) {
        guard b.count >= 22,b.count <= 128*1024*1024 else { throw invalid() }
        var end:Int?
        for p in stride(from:b.count-22,through:max(0,b.count-65557),by:-1) {
            if try u32(b,p) == 0x06054b50,p+22+(try u16(b,p+20)) == b.count { end=p; break }
        }
        guard let e=end,try u16(b,e+4)==0,try u16(b,e+6)==0 else { throw invalid() }
        let count=try u16(b,e+10), offset=try u32(b,e+16)
        guard count>0,count<=10000,count == (try u16(b,e+8)),offset<=e,try u32(b,e+12)==e-offset else { throw invalid() }
        var entries:[Entry]=[], names=Set<String>(), pos=offset, total=0
        for _ in 0..<count {
            guard pos<=e-46,try u32(b,pos)==0x02014b50 else { throw invalid() }
            let flags=try u16(b,pos+8), method=try u16(b,pos+10), checksum=try u32(b,pos+16), packed=try u32(b,pos+20), size=try u32(b,pos+24)
            let n=try u16(b,pos+28), extra=try u16(b,pos+30), comment=try u16(b,pos+32), disk=try u16(b,pos+34), attrs=try u32(b,pos+38), local=try u32(b,pos+42)
            let next=pos+46+n+extra+comment
            guard next<=e,disk==0,flags & 0x41 == 0,[0,8].contains(method),let name=String(bytes:b[pos+46..<pos+46+n],encoding:.utf8),!name.isEmpty,!name.contains("\\"),!name.contains("\0"),!name.contains(":") else { throw invalid() }
            let directory=name.hasSuffix("/")
            let path=directory ? String(name.dropLast()) : name
            let parts=path.split(separator:"/",omittingEmptySubsequences:false)
            let kind=(attrs >> 16) & 0xf000
            guard !parts.contains(where:{$0.isEmpty || $0=="." || $0==".."}),
                names.insert(path.lowercased()).inserted,
                kind==0 || kind==(directory ? 0x4000 : 0x8000),
                size<=128*1024*1024-total else { throw invalid() }
            total += size
            entries.append(Entry(name:name,flags:flags,method:method,checksum:UInt32(checksum),packed:packed,size:size,local:local,directory:directory))
            pos=next
        }
        guard pos==e else { throw invalid() }
        return (entries,offset)
    }
    private static func entryBytes(_ b:[UInt8],_ item:Entry,offset:Int,limit:Int) throws -> Data {
        let p=item.local
        guard p<=offset-30,try u32(b,p)==0x04034b50,try u16(b,p+6)==item.flags,try u16(b,p+8)==item.method else { throw invalid() }
        let n=try u16(b,p+26),extra=try u16(b,p+28),start=p+30+n+extra
        guard start<=offset,item.packed<=offset-start,Array(b[p+30..<p+30+n])==Array(item.name.utf8) else { throw invalid() }
        let bytes=try expand(Array(b[start..<start+item.packed]),method:item.method,size:item.size,limit:limit)
        guard crc32(bytes)==item.checksum else { throw invalid() }
        return Data(bytes)
    }
    public static func validateEncryptArchive(_ data:Data) throws {
        let b=Array(data)
        let (entries,_)=try handoffEntries(b)
        let metadata=entries.filter{!$0.directory && $0.name.split(separator:"/").suffix(2).map(String.init)==["sce_sys","param.sfo"]}
        guard metadata.count==1 else { throw WorkerError.invalid("Encrypt requires a ZIP containing exactly one decrypted save.") }
        guard try fromZIP(data) != nil else { throw invalid() }
    }
    /// Split an exported decrypted game ZIP into independent worker inputs.
    /// Preserve the existing single-save format, and never silently omit data
    /// outside a recognized slot in a multi-save archive.
    public static func importDecryptedArchives(_ data:Data,limit:Int)throws->[HandoffEntry] {
        let b=Array(data)
        let (entries,offset)=try handoffEntries(b)
        let files=entries.filter{!$0.directory}
        let metadata=files.filter{$0.name.split(separator:"/").suffix(2).map(String.init)==["sce_sys","param.sfo"]}
        guard !metadata.isEmpty else {
            throw WorkerError.invalid("No decrypted save metadata found. For encrypted images, choose Decrypt or Resign.")
        }
        if metadata.count==1 && data.count<=limit {
            try validateEncryptArchive(data)
            for file in files {
                try Task.checkCancellation()
                _=try entryBytes(b,file,offset:offset,limit:limit)
            }
            return [HandoffEntry(name:"workspace.zip",bytes:data)]
        }
        guard metadata.count<=512 else{throw WorkerError.invalid("Too many decrypted save slots")}
        let suffix="sce_sys/param.sfo"
        let roots=metadata.map{String($0.name.dropLast(suffix.count))}.sorted()
        for (index,root) in roots.enumerated() {
            guard !roots.enumerated().contains(where:{$0.offset != index && root.hasPrefix($0.element)}) else {
                throw WorkerError.invalid("Nested decrypted save slots are ambiguous.")
            }
        }
        var groups:[String:[Entry]]=[:]
        for file in files {
            try Task.checkCancellation()
            guard let root=roots.first(where:{file.name.hasPrefix($0)}) else {
                throw WorkerError.invalid("File is outside every decrypted save slot: "+file.name)
            }
            groups[root,default:[]].append(file)
        }
        var result:[HandoffEntry]=[],used=Set<String>()
        for (index,root) in roots.enumerated() {
            try Task.checkCancellation()
            let group=groups[root] ?? []
            let names=Set(group.map{String($0.name.dropFirst(root.count))})
            guard names.contains("chives.json"),names.contains("sce_sys/keystone"),names.contains("sce_sys/param.sfo") else {
                throw WorkerError.invalid("Incomplete decrypted save slot: "+root+" (chives.json, param.sfo and keystone are required).")
            }
            var total=0,contents:[HandoffEntry]=[]
            for file in group {
                try Task.checkCancellation()
                guard file.size<=limit-total else{throw WorkerError.invalid("A decrypted save slot exceeds the \(limit / (1024 * 1024)) MiB worker limit.")}
                let bytes=try entryBytes(b,file,offset:offset,limit:limit)
                contents.append(HandoffEntry(name:String(file.name.dropFirst(root.count)),bytes:bytes))
                total+=bytes.count
            }
            let archive=try storedZIP(contents,limit:limit)
            try validateEncryptArchive(archive)
            let slot=root.split(separator:"/").last.map(String.init) ?? "workspace"
            let base=String(slot.prefix(48))
            var name=base+".zip"
            if name.utf8.count>255 || !used.insert(name.lowercased()).inserted {
                name="slot-"+String(index+1)+"-"+UUID().uuidString+".zip"
                used.insert(name.lowercased())
            }
            result.append(HandoffEntry(name:name,bytes:archive))
        }
        return result
    }
    /// External encrypted PS5 ZIPs can have wrapper folders and multiple images.
    /// Reject mixed or unknown payloads rather than silently skipping save files.
    public static func importEncryptedImages(_ data:Data,limit:Int)throws->[HandoffEntry] {
        let b=Array(data)
        let (entries,offset)=try handoffEntries(b)
        if entries.contains(where:{!$0.directory && $0.name.split(separator:"/").suffix(2).map(String.init)==["sce_sys","param.sfo"]}) {
            throw WorkerError.invalid("This ZIP contains already decrypted saves. Select Encrypt, then Import files.")
        }
        var result:[HandoffEntry]=[],names=Set<String>()
        for entry in entries where !entry.directory {
            try Task.checkCancellation()
            let parts=entry.name.split(separator:"/")
            guard let last=parts.last else{throw invalid()}
            let name=String(last)
            if parts.first=="__MACOSX" || name==".DS_Store" {continue}
            guard name.utf8.count<=255,!name.utf8.contains(where:{$0<32 || $0==127}),
                  entry.size>=0x808,entry.size<=limit,result.count<512 else {
                throw WorkerError.invalid("Encrypted ZIP contains an unsupported file or an image over \(limit / (1024 * 1024)) MiB: "+name)
            }
            let bytes=try entryBytes(b,entry,offset:offset,limit:limit)
            guard bytes[0x800..<0x808].elementsEqual("pfsSKKey".utf8) else{
                throw WorkerError.invalid("Not an encrypted PS5 save image: "+name+". Decrypted saves belong under Encrypt.")
            }
            guard names.insert(name.lowercased()).inserted else{throw WorkerError.invalid("ZIP has duplicate save image names: "+name)}
            result.append(HandoffEntry(name:name,bytes:bytes))
        }
        guard !result.isEmpty else{throw WorkerError.invalid("No encrypted PS5 save images found in ZIP.")}
        return result
    }
    /// Extract only the expected IPA, never arbitrary artifact paths.
    public static func updateIPA(_ data:Data,expected:AppBuildVersion?=nil)throws->Data {
        let b=Array(data)
        let (entries,offset)=try handoffEntries(b)
        guard entries.count==1,let entry=entries.first,!entry.directory,
              (entry.name=="GarlicTransfer-iOS-prototype-unsigned.ipa" || AppBuildVersion(ipaFilename:entry.name,build:1) != nil),entry.size>22 else {
            throw WorkerError.invalid("Unexpected update artifact contents.")
        }
        let bytes=try entryBytes(b,entry,offset:offset,limit:128*1024*1024)
        if let expected {
            guard entry.name==expected.ipaFilename else{throw WorkerError.invalid("Actions IPA filename does not match its build.")}
            let inner=Array(bytes)
            let (files,offset)=try handoffEntries(inner)
            guard let info=files.first(where:{$0.name=="Payload/GarlicTransferIOS.app/Info.plist" && !$0.directory}) else{throw invalid()}
            let plist=try entryBytes(inner,info,offset:offset,limit:65536)
            guard let values=try PropertyListSerialization.propertyList(from:plist,options:[],format:nil) as? [String:Any],
                  let version=values["GarlicBuildVersion"] as? String,
                  let number=values["GarlicBuildNumber"] as? String,
                  let build=Int(number),AppBuildVersion(version:version,build:build)==expected else {
                throw WorkerError.invalid("Actions IPA version does not match its build.")
            }
        }
        return try validateRawUpdateIPA(bytes)
    }
    public static func validateRawUpdateIPA(_ bytes:Data)throws->Data {
        guard bytes.count<=128*1024*1024 else{throw WorkerError.invalid("IPA exceeds the update size limit.")}
        let inner=try handoffEntries(Array(bytes)).0
        guard inner.contains(where:{$0.name=="Payload/GarlicTransferIOS.app/Info.plist" && !$0.directory}),
              inner.contains(where:{$0.name=="Payload/GarlicTransferIOS.app/GarlicTransferIOS" && !$0.directory && $0.size>0}) else {
            throw WorkerError.invalid("The downloaded IPA does not contain the GarlicTransfer application.")
        }
        return bytes
    }
    public static func encryptedImage(_ data:Data,limit:Int) throws -> HandoffEntry {
        let b=Array(data)
        let (entries,offset)=try handoffEntries(b)
        guard entries.count==1,let entry=entries.first,!entry.directory,!entry.name.contains("/"),entry.size>0,entry.size<=limit else {
            throw WorkerError.invalid("Expected exactly one encrypted image within the supported size limit.")
        }
        let bytes=try entryBytes(b,entry,offset:offset,limit:limit)
        return HandoffEntry(name:entry.name,bytes:bytes)
    }
}


extension SaveOwner {
    public static func validTitle(_ id:String)->Bool {id.range(of:"^PPSA[0-9]{5}$",options:.regularExpression) != nil}
    public static func patchRegionSFO(_ original:Data,target:String)throws->(Data,String) {
        guard validTitle(target) else {throw WorkerError.invalid("Enter PPSA followed by five digits")}
        var b=Array(original)
        guard b.count>=20,b.count<=32768,Array(b.prefix(4))==[0,80,83,70],try u32(b,4)==0x101 else {throw invalid()}
        let keys=try u32(b,8),values=try u32(b,12),count=try u32(b,16)
        guard count>0,count<=(b.count-20)/16,keys>=20+count*16,keys<values,values<=b.count else {throw invalid()}
        var fields:[Range<Int>]=[],capacities:[Range<Int>]=[],names=Set<String>(),source:String?
        for i in 0..<count {
            let p=20+i*16,k=keys+(try u16(b,p)),length=try u32(b,p+4),capacity=try u32(b,p+8),start=values+(try u32(b,p+12))
            guard k<values,let end=b[k..<values].firstIndex(of:0),end>k,let name=String(bytes:b[k..<end],encoding:.ascii),names.insert(name).inserted,length<=capacity,start<=b.count,capacity<=b.count-start else {throw invalid()}
            let span=start..<start+capacity
            guard !capacities.contains(where:{$0.overlaps(span)}) else{throw invalid()}
            if capacity>0 {capacities.append(span)}
            fields.append(start..<start+length)
            if name=="TITLE_ID" {
                guard try u16(b,p+2)==0x0204,length==9 || (length==10 && b[start+9]==0),let title=String(bytes:b[start..<start+9],encoding:.ascii),validTitle(title) else{throw invalid()}
                source=title
            }
        }
        guard let source else{throw WorkerError.invalid("Missing TITLE_ID in param.sfo")}
        func word(_ v:UInt8)->Bool {(48...57).contains(v)||(65...90).contains(v)||(97...122).contains(v)}
        var locations:[Int]=[]
        for field in fields where field.count>=9 {
            for p in field.lowerBound...field.upperBound-9 {
                guard (p==field.lowerBound || !word(b[p-1])),(p+9==field.upperBound || !word(b[p+9])),
                    b[p]==80,b[p+1]==80,b[p+2]==83,b[p+3]==65,
                    let title=String(bytes:b[p..<p+9],encoding:.ascii),validTitle(title) else{continue}
                guard title==source else{throw WorkerError.invalid("Conflicting title IDs in param.sfo")}
                locations.append(p)
            }
        }
        for p in locations {b.replaceSubrange(p..<p+9,with:target.utf8)}
        return (Data(b),source)
    }
    public static func storedZIP(_ files:[HandoffEntry],limit:Int)throws->Data {
        guard !files.isEmpty,files.count<10000,limit<=128*1024*1024 else{throw invalid()}
        var archive=Data(),central=Data(),names=Set<String>()
        func u16(_ n:UInt16,_ d:inout Data){d.append(DownloadWire.le16(n))}
        func u32(_ n:UInt32,_ d:inout Data){d.append(DownloadWire.le32(n))}
        for f in files {
            let name=Data(f.name.utf8),path=f.name.hasSuffix("/") ? String(f.name.dropLast()) : f.name
            guard !name.isEmpty,name.count<=1024,!f.name.contains("\\"),!f.name.contains(":"),!f.name.contains("\0"),!path.split(separator:"/",omittingEmptySubsequences:false).contains(where:{$0.isEmpty || $0=="." || $0==".."}),names.insert(path.lowercased()).inserted,
                f.bytes.count<=limit-archive.count-30-name.count else{throw WorkerError.invalid("Prepared ZIP exceeds the size limit or contains unsafe paths")}
            let off=UInt32(archive.count),size=UInt32(f.bytes.count),crc=crc32(Array(f.bytes))
            u32(0x04034b50,&archive);u16(20,&archive);u16(0x800,&archive);u16(0,&archive);u16(0,&archive);u16(33,&archive)
            u32(crc,&archive);u32(size,&archive);u32(size,&archive);u16(UInt16(name.count),&archive);u16(0,&archive)
            archive.append(name);archive.append(f.bytes)
            u32(0x02014b50,&central);u16(20,&central);u16(20,&central);u16(0x800,&central);u16(0,&central);u16(0,&central);u16(33,&central)
            u32(crc,&central);u32(size,&central);u32(size,&central);u16(UInt16(name.count),&central)
            for _ in 0..<4 {u16(0,&central)}
            u32(0,&central);u32(off,&central);central.append(name)
        }
        guard central.count+22<=limit-archive.count else{throw WorkerError.invalid("Prepared ZIP exceeds worker input limit")}
        let offset=UInt32(archive.count)
        archive.append(central)
        u32(0x06054b50,&archive);u16(0,&archive);u16(0,&archive)
        u16(UInt16(files.count),&archive);u16(UInt16(files.count),&archive);u32(UInt32(central.count),&archive);u32(offset,&archive);u16(0,&archive)
        return archive
    }
    public static func prepareRegion(_ data:Data,target:String,keystone:Data,limit:Int)throws->Data {
        guard validTitle(target),[96,1024].contains(keystone.count),limit>0,limit<=128*1024*1024 else{throw WorkerError.invalid("Choose a target PPSA and its 96- or 1024-byte keystone")}
        try validateEncryptArchive(data)
        let b=Array(data)
        let (entries,offset)=try handoffEntries(b)
        let sfo=entries.filter{!$0.directory && $0.name.hasSuffix("sce_sys/param.sfo")}
        guard sfo.count==1,let metadata=sfo.first else{throw invalid()}
        let root=String(metadata.name.dropLast("sce_sys/param.sfo".count))
        guard entries.contains(where:{$0.name==root+"chives.json" && !$0.directory}),entries.contains(where:{$0.name==root+"sce_sys/keystone" && !$0.directory}) else {throw WorkerError.invalid("ReRegion requires a decrypted workspace with chives.json, param.sfo and keystone")}
        let original=try entryBytes(b,metadata,offset:offset,limit:32768)
        let (patched,source)=try patchRegionSFO(original,target:target)
        let omitted=Set(["PS5IMAGE","PS5PARAM","PS5KEY","PS5PARAM_SIZE"].map{root+$0})
        var files:[HandoffEntry]=[],total=0
        for e in entries {
            try Task.checkCancellation()
            if omitted.contains(e.name) || e.directory {continue}
            guard e.name.hasPrefix(root) else{throw WorkerError.invalid("Unexpected files outside decrypted save root")}
            var bytes:Data
            if e.name==metadata.name {bytes=patched}
            else if e.name==root+"sce_sys/keystone" {bytes=keystone}
            else {
                bytes=try entryBytes(b,e,offset:offset,limit:limit)
                if e.name==root+"chives.json" {
                    guard bytes.count<=1024*1024,var json=try JSONSerialization.jsonObject(with:bytes) as? [String:Any],json["title_id"] as? String==source else{throw WorkerError.invalid("Workspace title metadata does not match param.sfo")}
                    json["title_id"]=target;bytes=try JSONSerialization.data(withJSONObject:json,options:[.sortedKeys])
                } else if e.name.lowercased().hasSuffix("/param.sfo") {
                    let (copy,title)=try patchRegionSFO(bytes,target:target)
                    guard title==source else{throw WorkerError.invalid("Conflicting workspace title metadata")}
                    bytes=copy
                }
            }
            guard bytes.count<=limit-total else{throw WorkerError.invalid("Prepared ReRegion archive exceeds worker input limit")}
            total+=bytes.count
            files.append(HandoffEntry(name:e.name,bytes:bytes))
        }
        return try storedZIP(files,limit:limit)
    }
}

extension SaveOwner {
    // Paths and file types are checked by the same bounded ZIP parser used
    // by the encryption handoff. Callers must use a new staging directory.
    /// Read only manifests and declared raster artwork. For desktop SVG
    /// wrappers, extract embedded PNG bytes without rendering or executing SVG.
    public static func importSkinPackages(_ data:Data)throws->[SkinPackage] {
        guard data.count<=32*1024*1024 else{throw WorkerError.invalid("Skin ZIP exceeds 32 MiB.")}
        let b=Array(data)
        let (entries,offset)=try handoffEntries(b)
        let files=entries.filter{!$0.directory}
        let manifests=files.filter{
            let parts=$0.name.split(separator:"/")
            return parts.last=="skin.json" && parts.first != "__MACOSX"
        }
        guard !manifests.isEmpty,manifests.count<=20 else{throw WorkerError.invalid("ZIP must contain 1–20 skin.json files.")}
        var result:[SkinPackage]=[]
        for manifest in manifests {
            try Task.checkCancellation()
            let json=try entryBytes(b,manifest,offset:offset,limit:65536)
            let definition=try SkinDefinition(json:json)
            var image:Data?
            let prefix=String(manifest.name.dropLast("skin.json".count))
            for filename in [definition.brandLogo,definition.mascot].compactMap({$0}) {
                let ext=(filename as NSString).pathExtension.lowercased()
                guard ["png","svg"].contains(ext),
                      let entry=files.first(where:{$0.name==prefix+filename}),entry.size<=4*1024*1024 else{continue}
                let bytes=try entryBytes(b,entry,offset:offset,limit:4*1024*1024)
                if ext=="png",bytes.starts(with:[137,80,78,71,13,10,26,10]) {image=bytes;break}
                if ext=="svg",let png=embeddedSkinPNG(bytes) {image=png;break}
            }
            result.append(SkinPackage(definition:definition,mascotPNG:image))
        }
        return result
    }
    // Only decode a data:image/png URI from an SVG image element. No XML
    // entity expansion, remote fetching, HTML, SVG rendering or script execution.
    private static func embeddedSkinPNG(_ data:Data)->Data? {
        guard data.count<=4*1024*1024,let svg=String(data:data,encoding:.utf8),
              let regex=try? NSRegularExpression(pattern:#"<image\b[^>]*?\s(?:xlink:)?href\s*=\s*["']data:image/png;base64,([A-Za-z0-9+/=\r\n]+)["']"#,options:.caseInsensitive),
              let match=regex.firstMatch(in:svg,range:NSRange(svg.startIndex..<svg.endIndex,in:svg)),
              let capture=Range(match.range(at:1),in:svg) else{return nil}
        let encoded=svg[capture].replacingOccurrences(of:"\n",with:"").replacingOccurrences(of:"\r",with:"")
        guard let png=Data(base64Encoded:encoded),png.count<=4*1024*1024,
              png.starts(with:[137,80,78,71,13,10,26,10]) else{return nil}
        return png
    }
    public static func visitArchiveFiles(_ data:Data,write:(String,Data)throws->Void)throws {
        let b=Array(data)
        let (entries,offset)=try handoffEntries(b)
        for entry in entries where !entry.directory {
            try Task.checkCancellation()
            guard entry.name.utf8.count<=4096,
                entry.name.split(separator:"/").allSatisfy({$0.utf8.count<=255 && !$0.utf8.contains(where:{$0<32 || $0==127})}) else {throw invalid()}
            try write(entry.name,entryBytes(b,entry,offset:offset,limit:128*1024*1024))
        }
    }
}
