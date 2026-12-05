import Foundation
import GarlicCore

// The console supplies this catalogue during an approved read-only browse.
// Keep it private, keyed by the verified console identity, not the display name.
enum ConsoleUploadContext {
    static func folder(root:URL,host:String)throws->URL {
        let host=host.lowercased()
        guard host.utf8.count==12,PairingWire.hexBytes(host)?.count==6 else {throw WorkerError.invalid("Invalid console identity")}
        return root.appendingPathComponent("UploadContext",isDirectory:true).appendingPathComponent(host,isDirectory:true)
    }
    static func persist(root:URL,host:String,metadata:URL,regions:[String:Data])throws {
        let folder=try folder(root:root,host:host)
        let fm=FileManager.default
        try fm.createDirectory(at:folder,withIntermediateDirectories:true,attributes:[.protectionKey:FileProtectionType.complete])
        let bytes=try Data(contentsOf:metadata)
        guard bytes.count<=64*1024*1024,bytes.starts(with:Data("SQLite format 3\0".utf8)) else{throw WorkerError.invalid("Invalid original console catalogue")}
        // A single atomically replaced context prevents mixing catalogue and
        // registry data from two different browse sessions.
        let context=Context(metadata:bytes,regions:regions)
        try JSONEncoder().encode(context).write(to:folder.appendingPathComponent("context.json"),options:[.atomic,.completeFileProtection])
    }
    struct Context:Codable,Sendable {
        let metadata:Data
        let regions:[String:Data]
    }
    static func load(root:URL,host:String)throws->Context {
        let url=try folder(root:root,host:host).appendingPathComponent("context.json")
        guard let size=try? url.resourceValues(forKeys:[.fileSizeKey]).fileSize,size>0,size<=90*1024*1024 else {
            throw WorkerError.invalid("Refresh PS5 metadata first: open PS5 to iPhone, wait for the save list and finish the session. Existing encrypted saves do not need to be processed again.")
        }
        let value=try JSONDecoder().decode(Context.self,from:Data(contentsOf:url))
        guard value.metadata.count<=64*1024*1024,value.metadata.starts(with:Data("SQLite format 3\0".utf8)) else{throw WorkerError.invalid("Cached console catalogue is invalid")}
        return value
    }
}
