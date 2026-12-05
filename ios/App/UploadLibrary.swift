import Foundation
import SQLite3
import CryptoKit
import GarlicCore

struct UploadPreparationInput:Sendable {
    let original:DownloadedFile
    let result:URL
    let originalManifest:URL
}
struct ExternalUploadInput:Sendable {
    let result:URL
    let account:String
}
struct PreparedUpload:Sendable {
    let root:URL
    let count:Int
    let bytes:UInt64
    let title:String
    let user:String
    let entryID:UInt32
    let login:String
    let region:Data?
}
/// Builds an isolated, same-title/same-user source library. This does not
/// open a listener or write to a console. Source server will consume it.
enum UploadLibrary {
    private struct Payload:Codable {
        let path:String
        let file:String
        let size:UInt64
        let sha256:String
        let header:String
    }
    private struct Entry:Codable {
        let files:[Payload]
        let final_header:String
    }
    private static func hex(_ data:Data)->String {data.map{String(format:"%02x",Int($0))}.joined()}
    private static func sqlQuote(_ value:String)->String {"'"+value.replacingOccurrences(of:"'",with:"''")+"'"}
    private static func createMetadata(context:ConsoleUploadContext.Context,output:URL,user:String,title:String,size:UInt64,backup:UInt64,external:Bool=false)throws->(UInt32,String) {
        guard let numeric=UInt32(user,radix:16) else{throw WorkerError.invalid("Invalid console user")}
        try context.metadata.write(to:output,options:[.atomic,.completeFileProtection])
        var handle:OpaquePointer?
        let rc=sqlite3_open_v2(output.path,&handle,SQLITE_OPEN_READWRITE|SQLITE_OPEN_NOMUTEX,nil)
        defer{if let handle{sqlite3_close(handle)}}
        guard rc==SQLITE_OK,let db=handle else{throw WorkerError.invalid("Cannot open original console catalogue")}
        func exec(_ sql:String)throws {
            guard sqlite3_exec(db,sql,nil,nil,nil)==SQLITE_OK else{throw WorkerError.invalid("Cannot filter original console catalogue: "+String(cString:sqlite3_errmsg(db)))}
        }
        func row(_ sql:String)throws->[String] {
            var stmt:OpaquePointer?
            guard sqlite3_prepare_v2(db,sql,-1,&stmt,nil)==SQLITE_OK,let stmt else{throw WorkerError.invalid("Original console catalogue schema not supported")}
            defer{sqlite3_finalize(stmt)}
            guard sqlite3_step(stmt)==SQLITE_ROW else{throw WorkerError.invalid("Original console user or save is missing. Refresh metadata in PS5 to iPhone.")}
            let values=(0..<sqlite3_column_count(stmt)).map{index in sqlite3_column_text(stmt,index).map{String(cString:$0)} ?? ""}
            guard sqlite3_step(stmt)==SQLITE_DONE else{throw WorkerError.invalid("Ambiguous original console catalogue row")}
            return values
        }
        let uid=String(numeric),t=sqlQuote(title)
        let path="/user/home/\(user)/savedata_prospero/\(title)"
        let dest=sqlQuote(path+"/"),alt=sqlQuote(path)
        try exec("PRAGMA trusted_schema=OFF;")
        let userRow=try row("SELECT * FROM user_info_tbl WHERE user_id="+uid)
        guard userRow.count==14 else{throw WorkerError.invalid("Unsupported original user row")}
        let entry:UInt32
        if external {
            entry=0x10000
        } else {
            let dirRow=try row("SELECT id FROM dir_entry_info_tbl WHERE target_type=3 AND lower(path) IN (lower("+dest+"),lower("+alt+"))")
            guard let originalEntry=UInt32(dirRow[0]) else{throw WorkerError.invalid("Invalid original catalogue entry ID")}
            entry=originalEntry
            _=try row("SELECT * FROM users_savedata_tbl WHERE user_id="+uid+" AND upper(title_id)="+t)
        }
        try exec("BEGIN IMMEDIATE;")
        do {
            // Preserve the actual console user/account/UUID and save layout.
            // Normalize only the same flags as the Windows implementation.
            try exec("CREATE TEMP TABLE transfer_user AS SELECT * FROM user_info_tbl WHERE user_id="+uid)
            var info:OpaquePointer?
            guard sqlite3_prepare_v2(db,"PRAGMA table_info(user_info_tbl)",-1,&info,nil)==SQLITE_OK,let info else{throw WorkerError.invalid("Cannot inspect user catalogue columns")}
            var cols:[String]=[]
            while sqlite3_step(info)==SQLITE_ROW {
                if let raw=sqlite3_column_text(info,1) {cols.append("\""+String(cString:raw).replacingOccurrences(of:"\"",with:"\"\"")+"\"")}
            }
            sqlite3_finalize(info)
            guard cols.count==14 else{throw WorkerError.invalid("Unsupported user catalogue columns")}
            let flags=[cols[7]+"='np'",cols[8]+"=1",cols[9]+"=1",cols[10]+"=0",cols[12]+"=1",cols[13]+"=1"]
            try exec("UPDATE transfer_user SET "+flags.joined(separator:","))
            for table in ["app_info_tbl","app_service_ac_tbl","app_service_fgc_tbl","capture_info_tbl"] {try exec("DELETE FROM "+table)}
            try exec("DELETE FROM user_info_tbl; INSERT INTO user_info_tbl SELECT * FROM transfer_user; DROP TABLE transfer_user")
            if external {
                // Upstream external-save catalogue format; preserve actual user row.
                try exec("DELETE FROM dir_entry_info_tbl; DELETE FROM users_savedata_tbl")
                try exec("INSERT INTO users_savedata_tbl VALUES (\(uid),\(t),\(t),\(size),\(backup),1,1,0,\(Int64(Date().timeIntervalSince1970)))")
                try exec("INSERT INTO dir_entry_info_tbl VALUES (\(entry),\(dest),1,3,0,'','',\(size),\(size),\(size),0)")
            } else {
                try exec("DELETE FROM dir_entry_info_tbl WHERE id<>"+String(entry))
                try exec("UPDATE dir_entry_info_tbl SET actual_size=\(size),transfer_size=\(size),required_size=\(size) WHERE id=\(entry)")
                try exec("DELETE FROM users_savedata_tbl WHERE user_id<>"+uid+" OR upper(title_id)<>"+t)
                try exec("UPDATE users_savedata_tbl SET size=\(size),bu_size=\(backup)")
            }
            try exec("COMMIT;")
        } catch {try? exec("ROLLBACK;");throw error}
        guard try row("PRAGMA integrity_check")==["ok"] else{throw WorkerError.invalid("Filtered catalogue integrity check failed")}
        return (entry,userRow[4])
    }
    private struct OriginalManifest:Decodable {
        let files:[DownloadedFile]
        let finalHeader:Data
    }
    static func prepare(_ inputs:[UploadPreparationInput],root:URL,context:ConsoleUploadContext.Context)throws->PreparedUpload {
        guard let first=inputs.first,inputs.count<=512 else{throw WorkerError.invalid("Select at least one and at most 512 images")}
        guard inputs.allSatisfy({$0.originalManifest==first.originalManifest}) else{throw WorkerError.invalid("Select saves from the same original download session")}
        let manifestSize=try first.originalManifest.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
        guard manifestSize>0,manifestSize<=4*1024*1024 else{throw WorkerError.invalid("Original download manifest unavailable")}
        let captured=try JSONDecoder().decode(OriginalManifest.self,from:Data(contentsOf:first.originalManifest))
        let ids=Set(inputs.map{$0.original.id})
        guard ids.count==inputs.count else{throw WorkerError.invalid("Duplicate original save selection")}
        let ordered=captured.files.compactMap{original in inputs.first(where:{$0.original.id==original.id && $0.original.wireHeader==original.wireHeader && $0.original.sourcePath==original.sourcePath})}
        guard ordered.count==inputs.count,Set(ordered.map{$0.original.id})==ids else{throw WorkerError.invalid("Selected saves do not match the original transfer manifest")}
        let user=first.original.owner.lowercased(),title=first.original.title
        guard SaveOwner.validTitle(title),user.range(of:"^[0-9a-f]{8}$",options:.regularExpression) != nil else{throw WorkerError.invalid("Missing original title or console user")}
        let name=first.original.displayOwner
        guard !name.isEmpty,name.utf8.count<=512,!name.contains("\0") else{throw WorkerError.invalid("Invalid console username")}
        let entry:UInt32=first.original.entryID
        let fm=FileManager.default
        let stage=root.appendingPathComponent(UUID().uuidString,isDirectory:true)
        let assets=stage.appendingPathComponent("assets",isDirectory:true).appendingPathComponent(String(entry),isDirectory:true)
        try fm.createDirectory(at:assets,withIntermediateDirectories:true,attributes:[.protectionKey:FileProtectionType.complete])
        var completed=false
        defer{if !completed {try? fm.removeItem(at:stage)}}
        var total:UInt64=0,backup:UInt64=0,paths=Set<String>(),payloads:[Payload]=[]
        for input in ordered {
            try Task.checkCancellation()
            let original=input.original
            guard original.title==title,original.owner.lowercased()==user else{throw WorkerError.invalid("Prepare only one game and original console user at a time")}
            let path="/user/home/\(user)/savedata_prospero/\(title)/\(original.name)"
            guard original.sourcePath.lowercased()==path.lowercased(),paths.insert(path.lowercased()).inserted else{throw WorkerError.invalid("Duplicate or mismatched original save path")}
            let sourceHeader=try DownloadWire.fileRecord(original.wireHeader,entry:original.entryID)
            guard !sourceHeader.final,sourceHeader.path==original.sourcePath,sourceHeader.size==original.size else{throw WorkerError.invalid("Original transfer record does not match")}
            let v=try input.result.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey,.fileSizeKey])
            guard v.isRegularFile==true,v.isSymbolicLink != true,let size=v.fileSize,size>0,size<=128*1024*1024 else{throw WorkerError.invalid("Invalid result ZIP")}
            let image=try SaveOwner.encryptedImage(Data(contentsOf:input.result,options:.mappedIfSafe),limit:WorkerClient.maxInput)
            // Never guess a destination from a worker-generated filename.
            // This stage only allows restoring the exact original save slot.
            guard image.name==original.name else{throw WorkerError.invalid("Encrypted image name differs from original slot: "+original.name)}
            let bytes=UInt64(image.bytes.count)
            guard bytes<=512*1024*1024-total else{throw WorkerError.invalid("Upload library exceeds 512 MiB")}
            let header=try UploadWire.restoredRecord(original.wireHeader,originalEntry:original.entryID,entry:entry,path:path,size:bytes)
            try image.bytes.write(to:assets.appendingPathComponent(original.name),options:[.atomic,.completeFileProtection])
            payloads.append(Payload(path:path,file:original.name,size:bytes,sha256:hex(Data(SHA256.hash(data:image.bytes))),header:hex(header)))
            total+=bytes
            if original.name.hasPrefix("sdimg_sce_bu_") || (original.name.hasPrefix("sce_bu_") && original.name.hasSuffix(".bin")) {backup+=bytes}
        }
        let final=try UploadWire.restoredFinal(captured.finalHeader,originalEntry:entry,entry:entry)
        let manifest=[String(entry):Entry(files:payloads,final_header:hex(final))]
        let encoder=JSONEncoder();encoder.outputFormatting=[.prettyPrinted,.sortedKeys]
        let data=try encoder.encode(manifest)
        try data.write(to:stage.appendingPathComponent("metadata.manifest.json"),options:[.atomic,.completeFileProtection])
        try data.write(to:assets.appendingPathComponent("manifest.json"),options:[.atomic,.completeFileProtection])
        let (actual,login)=try createMetadata(context:context,output:stage.appendingPathComponent("metadata.db"),user:user,title:title,size:total,backup:backup)
        guard actual==entry else{throw WorkerError.invalid("Original catalogue entry changed. Download this game's saves again before restoring.")}
        completed=true
        return PreparedUpload(root:stage,count:payloads.count,bytes:total,title:title,user:name,entryID:entry,login:login,region:context.regions[user])
    }
    /// Resolve the worker's little-endian PSN account bytes to a real user
    /// row from the paired console. Never fabricate a user or account.
    private static func externalUser(_ account:String,context:ConsoleUploadContext.Context,stage:URL)throws->(id:String,name:String) {
        guard let reversed=AccountID.reversed(account),let numeric=UInt64(reversed,radix:16),numeric != 0 else{throw WorkerError.invalid("Invalid target account.")}
        let catalogue=stage.appendingPathComponent("account-check.db")
        try context.metadata.write(to:catalogue,options:[.atomic,.completeFileProtection])
        defer{try? FileManager.default.removeItem(at:catalogue)}
        var db:OpaquePointer?
        let rc=sqlite3_open_v2(catalogue.path,&db,SQLITE_OPEN_READONLY|SQLITE_OPEN_NOMUTEX,nil)
        defer{if let db{sqlite3_close(db)}}
        guard rc==SQLITE_OK,let db else{throw WorkerError.invalid("Cannot read paired PS5 catalogue.")}
        var stmt:OpaquePointer?
        guard sqlite3_prepare_v2(db,"SELECT user_id,user_name FROM user_info_tbl WHERE account_id = ?",-1,&stmt,nil)==SQLITE_OK,let stmt else{throw WorkerError.invalid("Unsupported PS5 account catalogue.")}
        defer{sqlite3_finalize(stmt)}
        sqlite3_bind_int64(stmt,1,Int64(bitPattern:numeric))
        guard sqlite3_step(stmt)==SQLITE_ROW,let uid=UInt32(exactly:sqlite3_column_int64(stmt,0)),let raw=sqlite3_column_text(stmt,1) else{throw WorkerError.invalid("Target account not found on paired PS5. Refresh metadata or encrypt/resign for the correct PSN account.")}
        let name=String(cString:raw)
        guard sqlite3_step(stmt)==SQLITE_DONE,!name.isEmpty,name.utf8.count<=512 else{throw WorkerError.invalid("Ambiguous or invalid target PS5 user.")}
        return (String(format:"%08x",uid),name)
    }
    static func prepareExternal(_ inputs:[ExternalUploadInput],title:String,root:URL,context:ConsoleUploadContext.Context)throws->PreparedUpload {
        guard let first=inputs.first,inputs.count<=512,SaveOwner.validTitle(title),
              inputs.allSatisfy({$0.account==first.account}) else{throw WorkerError.invalid("Select one game and one target account per transfer.")}
        let fm=FileManager.default
        let stage=root.appendingPathComponent(UUID().uuidString,isDirectory:true)
        let entry:UInt32=0x10000
        let assets=stage.appendingPathComponent("assets",isDirectory:true).appendingPathComponent(String(entry),isDirectory:true)
        try fm.createDirectory(at:assets,withIntermediateDirectories:true,attributes:[.protectionKey:FileProtectionType.complete])
        var completed=false
        defer{if !completed {try? fm.removeItem(at:stage)}}
        let user=try externalUser(first.account,context:context,stage:stage)
        var total:UInt64=0,backup:UInt64=0,names=Set<String>(),payloads:[Payload]=[]
        for input in inputs {
            try Task.checkCancellation()
            let v=try input.result.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey,.fileSizeKey])
            guard v.isRegularFile==true,v.isSymbolicLink != true,let size=v.fileSize,size>0,size<=128*1024*1024 else{throw WorkerError.invalid("Invalid result ZIP.")}
            let image=try SaveOwner.encryptedImage(Data(contentsOf:input.result,options:.mappedIfSafe),limit:WorkerClient.maxInput)
            let name=image.name
            guard name.lowercased() != "manifest.json",names.insert(name.lowercased()).inserted else{throw WorkerError.invalid("Duplicate or reserved encrypted image filename.")}
            let path="/user/home/\(user.id)/savedata_prospero/\(title)/\(name)"
            let bytes=UInt64(image.bytes.count)
            guard bytes<=512*1024*1024-total else{throw WorkerError.invalid("Upload library exceeds 512 MiB.")}
            let header=try UploadWire.record(entry:entry,path:path,size:bytes)
            try image.bytes.write(to:assets.appendingPathComponent(name),options:[.atomic,.completeFileProtection])
            payloads.append(Payload(path:path,file:name,size:bytes,sha256:hex(Data(SHA256.hash(data:image.bytes))),header:hex(header)))
            total+=bytes
            if name.hasPrefix("sdimg_sce_bu_") || (name.hasPrefix("sce_bu_") && name.hasSuffix(".bin")) {backup+=bytes}
        }
        let manifest=[String(entry):Entry(files:payloads,final_header:hex(UploadWire.final(entry:entry)))]
        let encoder=JSONEncoder();encoder.outputFormatting=[.prettyPrinted,.sortedKeys]
        let data=try encoder.encode(manifest)
        try data.write(to:stage.appendingPathComponent("metadata.manifest.json"),options:[.atomic,.completeFileProtection])
        try data.write(to:assets.appendingPathComponent("manifest.json"),options:[.atomic,.completeFileProtection])
        let (actual,login)=try createMetadata(context:context,output:stage.appendingPathComponent("metadata.db"),user:user.id,title:title,size:total,backup:backup,external:true)
        guard actual==entry else{throw WorkerError.invalid("External catalogue entry mismatch.")}
        completed=true
        return PreparedUpload(root:stage,count:payloads.count,bytes:total,title:title,user:user.name,entryID:entry,login:login,region:context.regions[user.id])
    }

}
