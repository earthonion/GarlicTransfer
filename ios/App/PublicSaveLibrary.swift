import Foundation
import GarlicCore

// Only public copies live in Documents. Queue/checkpoints, approval and
// credentials remain in Application Support/Keychain. A private receipt
// prevents recreating a copy that the user moved or deleted in Files.
actor PublicSaveLibrary {
    private let fm=FileManager.default
    private var documents:URL {fm.urls(for:.documentDirectory,in:.userDomainMask)[0]}
    private let privateRoot:URL
    init(privateRoot:URL) {self.privateRoot=privateRoot}
    private var receipts:URL {privateRoot.appendingPathComponent("FilePublications",isDirectory:true)}
    private var staging:URL {privateRoot.appendingPathComponent("FilePublicationStaging",isDirectory:true)}
    private func mkdir(_ url:URL)throws {
        try fm.createDirectory(at:url,withIntermediateDirectories:true,attributes:[.protectionKey:FileProtectionType.complete])
    }
    func initialize()throws {
        for folder in ["Downloads","Decrypted","Encrypted","Resigned","Imports","Exports"] {
            try mkdir(documents.appendingPathComponent(folder,isDirectory:true))
        }
        try mkdir(receipts);try mkdir(staging)
    }
    private func clean(_ input:String)->String {
        let forbidden=CharacterSet(charactersIn:"/\\:\0").union(.controlCharacters)
        let value=input.components(separatedBy:forbidden).joined(separator:"_").trimmingCharacters(in:.whitespacesAndNewlines)
        let name=String(value.prefix(72))
        return name.isEmpty || name=="." || name==".." ? "Save" : name
    }
    private func receipt(_ id:UUID,_ kind:String)->URL {receipts.appendingPathComponent(kind+"-"+id.uuidString)}
    private func alreadyPublished(_ id:UUID,_ kind:String)->Bool {fm.fileExists(atPath:receipt(id,kind).path)}
    private func mark(_ id:UUID,_ kind:String)throws {
        try Data("published".utf8).write(to:receipt(id,kind),options:[.atomic,.completeFileProtection])
    }
    private func unique(_ directory:URL,_ name:String)->URL {
        let candidate=directory.appendingPathComponent(name)
        if !fm.fileExists(atPath:candidate.path) {return candidate}
        return directory.appendingPathComponent(UUID().uuidString+"-"+name)
    }
    private func copyProtected(_ source:URL,to dest:URL)throws {
        let values=try source.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
        guard values.isRegularFile==true,values.isSymbolicLink != true else {throw WorkerError.invalid("Publication source is not a regular file")}
        try fm.copyItem(at:source,to:dest)
        try fm.setAttributes([.protectionKey:FileProtectionType.complete],ofItemAtPath:dest.path)
    }
    func publishDownload(id:UUID,source:URL,filename:String,game:String,titleID:String,owner:String,batch:String)throws {
        try initialize()
        guard !alreadyPublished(id,"download") else{return}
        let group=documents.appendingPathComponent("Downloads",isDirectory:true)
            .appendingPathComponent(clean(game)+" - "+clean(titleID),isDirectory:true)
            .appendingPathComponent(clean(owner),isDirectory:true)
            .appendingPathComponent(clean(batch),isDirectory:true)
        try mkdir(group)
        let temp=staging.appendingPathComponent(UUID().uuidString)
        defer{try? fm.removeItem(at:temp)}
        try copyProtected(source,to:temp)
        try fm.moveItem(at:temp,to:unique(group,clean(filename)))
        try mark(id,"download")
    }
    // Never follow a user-created symbolic link in the public library.
    private func ensureGroup(_ group:URL)throws {
        if fm.fileExists(atPath:group.path) {
            let values=try group.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
            guard values.isDirectory==true,values.isSymbolicLink != true else {
                throw WorkerError.invalid("The public save group is not a regular directory")
            }
        } else {try mkdir(group)}
    }
    // Migrate only the original, still-present public copy. A separate
    // receipt makes this a one-time change, so subsequent user moves or
    // deletions in Files are respected. Private job files are never moved.
    private func groupExisting(id:UUID,parent:URL,group:URL,oldName:String)throws {
        guard !alreadyPublished(id,"grouped-result") else{return}
        let old=parent.appendingPathComponent(oldName,isDirectory:true)
        if fm.fileExists(atPath:old.path) {
            let values=try old.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
            if values.isDirectory==true,values.isSymbolicLink != true {
                try ensureGroup(group)
                try fm.moveItem(at:old,to:unique(group,oldName))
            }
        }
        try mark(id,"grouped-result")
    }
    private func workspaceReceipt(_ id:UUID)->URL {receipt(id,"workspace")}
    func workspaceURL(_ id:UUID)throws->URL {
        let data=try Data(contentsOf:workspaceReceipt(id))
        guard let parts=try? JSONDecoder().decode([String].self,from:data),parts.count==2,
            parts.allSatisfy({!$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("/")}) else {
            throw WorkerError.invalid("Workspace location is invalid")
        }
        var url=documents.appendingPathComponent("Decrypted",isDirectory:true)
        for part in parts {
            url=url.appendingPathComponent(part,isDirectory:true)
            let v=try url.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
            guard v.isDirectory==true,v.isSymbolicLink != true else{throw WorkerError.invalid("Workspace moved or unavailable, import its current folder instead")}
        }
        return url
    }
    func gameWorkspace(ids:[UUID])throws->URL {
        guard !ids.isEmpty else{throw WorkerError.invalid("No decrypted saves available")}
        var group:URL?
        for id in ids {
            let folder=try workspaceURL(id).deletingLastPathComponent()
            if let group,group != folder {throw WorkerError.invalid("Workspace locations differ, choose the game folder in Files")}
            group=folder
        }
        guard let group else{throw WorkerError.invalid("Workspace unavailable")}
        return group
    }
    func writeWorkspaceExport(_ bytes:Data,name:String)throws->URL {
        let folder=documents.appendingPathComponent("Exports",isDirectory:true)
        try ensureGroup(folder)
        let target=unique(folder,clean(name)+".zip")
        try bytes.write(to:target,options:[.atomic,.completeFileProtection])
        return target
    }
    func workspaceArchive(_ id:UUID)throws->Data {
        try SaveWorkspace.archive(workspaceURL(id))
    }
    func publishWorkspace(id:UUID,source:URL,label:String,gameGroup:String,slot:String)throws {
        try initialize()
        guard !alreadyPublished(id,"workspace") else{return}
        let root=documents.appendingPathComponent("Decrypted",isDirectory:true)
        let game=root.appendingPathComponent(clean(gameGroup),isDirectory:true)
        try ensureGroup(game)
        let oldName=clean(label)+" - "+String(id.uuidString.prefix(8))
        let legacy=[game.appendingPathComponent(oldName,isDirectory:true),root.appendingPathComponent(oldName,isDirectory:true)]
        let destination=unique(game,clean(slot))
        let parts=[game.lastPathComponent,destination.lastPathComponent]
        let receiptData=try JSONEncoder().encode(parts)
        if alreadyPublished(id,"result") {
            // Migrate existing extracted edits, not the untouched private ZIP.
            // If the user moved/deleted the old public copy, respect that.
            guard let old=legacy.first(where:{fm.fileExists(atPath:$0.path)}) else{return}
            let oldValues=try old.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
            guard oldValues.isDirectory==true,oldValues.isSymbolicLink != true else{throw WorkerError.invalid("Invalid legacy workspace")}
            let extracted=old.appendingPathComponent("Extracted",isDirectory:true)
            let values=try extracted.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
            guard values.isDirectory==true,values.isSymbolicLink != true else{throw WorkerError.invalid("Legacy extraction unavailable, keep existing ZIP or import it manually")}
            try fm.moveItem(at:extracted,to:destination)
            do {try receiptData.write(to:workspaceReceipt(id),options:[.atomic,.completeFileProtection])}
            catch {try? fm.moveItem(at:destination,to:extracted);throw error}
            // Remove a public ZIP only when it is identical to the protected
            // private original. Any user-modified ZIP or other file stays.
            let zip=old.appendingPathComponent("result-decrypt.zip")
            if let v=try? zip.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey]),v.isRegularFile==true,v.isSymbolicLink != true,
                fm.contentsEqual(atPath:zip.path,andPath:source.path) {try? fm.removeItem(at:zip)}
            if (try? fm.contentsOfDirectory(atPath:old.path).isEmpty)==true {try? fm.removeItem(at:old)}
            return
        }
        let temp=staging.appendingPathComponent(UUID().uuidString,isDirectory:true)
        try mkdir(temp);defer{try? fm.removeItem(at:temp)}
        let size=try source.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
        guard size>0,size<=128*1024*1024 else{throw WorkerError.invalid("Result exceeds extraction limit")}
        try SaveOwner.visitArchiveFiles(Data(contentsOf:source,options:.mappedIfSafe)){name,bytes in
            let path=temp.appendingPathComponent(name)
            try mkdir(path.deletingLastPathComponent())
            guard !fm.fileExists(atPath:path.path) else{throw WorkerError.invalid("Conflicting archive path")}
            try bytes.write(to:path,options:[.atomic,.completeFileProtection])
        }
        _=try SaveWorkspace.roots(temp)
        try fm.moveItem(at:temp,to:destination)
        do {try receiptData.write(to:workspaceReceipt(id),options:[.atomic,.completeFileProtection])}
        catch {try? fm.removeItem(at:destination);throw error}
    }
    // Return a warning if extraction fails; the original result ZIP is
    // still made available. Never publish a partially extracted directory.
    func publishResult(id:UUID,source:URL,operation:String,label:String,gameGroup:String? = nil)throws->String? {
        try initialize()
        let category:String
        switch operation {
        case "decrypt":category="Decrypted"
        case "encrypt":category="Encrypted"
        case "resign":category="Resigned"
        default:throw WorkerError.invalid("Unsupported public result type")
        }
        let categoryRoot=documents.appendingPathComponent(category,isDirectory:true)
        let name=clean(label)+" - "+String(id.uuidString.prefix(8))
        let group=operation=="decrypt" ? gameGroup.map{categoryRoot.appendingPathComponent(clean($0),isDirectory:true)} : nil
        if alreadyPublished(id,"result") {
            if let group {try groupExisting(id:id,parent:categoryRoot,group:group,oldName:name)}
            return nil
        }
        if let group {try ensureGroup(group)}
        let parent=group ?? categoryRoot
        let temp=staging.appendingPathComponent(UUID().uuidString,isDirectory:true)
        try mkdir(temp)
        defer{try? fm.removeItem(at:temp)}
        let zip=temp.appendingPathComponent("result-"+operation+".zip")
        try copyProtected(source,to:zip)
        let extracted=temp.appendingPathComponent("Extracted",isDirectory:true)
        var warning:String?
        do {
            try mkdir(extracted)
            let size=try zip.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
            guard size>0,size<=128*1024*1024 else{throw WorkerError.invalid("Result exceeds automatic extraction limit")}
            try SaveOwner.visitArchiveFiles(Data(contentsOf:zip,options:.mappedIfSafe)){name,bytes in
                let path=extracted.appendingPathComponent(name)
                try mkdir(path.deletingLastPathComponent())
                guard !fm.fileExists(atPath:path.path) else {throw WorkerError.invalid("Conflicting archive path")}
                try bytes.write(to:path,options:[.atomic,.completeFileProtection])
            }
        } catch {
            try? fm.removeItem(at:extracted)
            warning="Result ZIP published, but automatic extraction failed: \(error.localizedDescription)"
        }
        try fm.moveItem(at:temp,to:unique(parent,name))
        try mark(id,"result")
        if group != nil {try mark(id,"grouped-result")}
        return warning
    }
}
