import Foundation

/// Bounded, read-only snapshots of editable PS5 workspaces. Never follow
/// symlinks, silently omit save files, or combine independent save roots.
public enum SaveWorkspace {
    private static let keys:Set<URLResourceKey> = [.isDirectoryKey,.isRegularFileKey,.isSymbolicLinkKey,.fileSizeKey]
    private static func kind(_ url:URL)throws->URLResourceValues {
        let v=try url.resourceValues(forKeys:keys)
        guard v.isSymbolicLink != true, v.isDirectory==true || v.isRegularFile==true else {
            throw WorkerError.invalid("Workspace contains a symbolic link or unsupported file")
        }
        return v
    }
    private static func files(_ root:URL,limit:Int)throws->[URL] {
        guard try kind(root).isDirectory==true else{throw WorkerError.invalid("Choose a workspace folder")}
        let fm=FileManager.default
        var pending=[root],result:[URL]=[],count=0,total=0
        while let dir=pending.popLast() {
            try Task.checkCancellation()
            for url in try fm.contentsOfDirectory(at:dir,includingPropertiesForKeys:Array(keys)) {
                try Task.checkCancellation()
                count+=1
                guard count<10000 else{throw WorkerError.invalid("Workspace has too many entries")}
                let v=try kind(url)
                if v.isDirectory==true {pending.append(url)}
                else {
                    guard let size=v.fileSize,size>=0,size<=limit-total else{throw WorkerError.invalid("Workspace exceeds the size limit")}
                    total+=size
                    result.append(url)
                }
            }
        }
        return result.sorted{$0.path<$1.path}
    }
    private static func path(_ file:URL,under root:URL)throws->String {
        let prefix=root.standardizedFileURL.path.hasSuffix("/") ? root.standardizedFileURL.path : root.standardizedFileURL.path+"/"
        let p=file.standardizedFileURL.path
        guard p.hasPrefix(prefix) else{throw WorkerError.invalid("File is outside workspace")}
        return String(p.dropFirst(prefix.count))
    }
    public static func roots(_ root:URL)throws->[URL] {
        let entries=try files(root,limit:512*1024*1024)
        let names=Set(entries.map{$0.standardizedFileURL.path})
        let roots=entries.filter{$0.lastPathComponent=="param.sfo" && $0.deletingLastPathComponent().lastPathComponent=="sce_sys"}.map{$0.deletingLastPathComponent().deletingLastPathComponent()}.filter {
            names.contains($0.appendingPathComponent("chives.json").standardizedFileURL.path) &&
            names.contains($0.appendingPathComponent("sce_sys/keystone").standardizedFileURL.path)
        }.sorted{$0.path<$1.path}
        guard !roots.isEmpty else{throw WorkerError.invalid("No complete PS5 saves found (chives.json, sce_sys/param.sfo and keystone are required)")}
        for r in roots {
            guard !roots.contains(where:{$0 != r && r.standardizedFileURL.path.hasPrefix($0.standardizedFileURL.path+"/")}) else{throw WorkerError.invalid("Nested save roots are ambiguous")}
        }
        return roots
    }
    public static func archive(_ root:URL,limit:Int=WorkerClient.maxInput,single:Bool=true)throws->Data {
        let base:URL
        if single {
            let found=try roots(root)
            guard found.count==1,let first=found.first else{throw WorkerError.invalid("Select one save slot or use batch workspace import")}
            base=first
        } else { _=try roots(root);base=root }
        var entries:[SaveOwner.HandoffEntry]=[],total=0
        for url in try files(base,limit:limit) {
            try Task.checkCancellation()
            let name=try path(url,under:base)
            let v=try kind(url)
            guard let size=v.fileSize,size<=limit-total else{throw WorkerError.invalid("Workspace changed or exceeds size limit")}
            let data=try Data(contentsOf:url,options:.mappedIfSafe)
            guard data.count==size else{throw WorkerError.invalid("Workspace file changed while reading")}
            total+=size
            entries.append(.init(name:name,bytes:Data(data)))
        }
        let archive=try SaveOwner.storedZIP(entries,limit:limit)
        if single {try SaveOwner.validateEncryptArchive(archive)}
        return archive
    }
}
