import Foundation

public enum LocalWorkerArchive {
    public static func parameters(operation:Operation,account:String,targetTitle:String?)throws->[String:Any] {
        var params:[String:Any]=[:]
        if operation == .decrypt {params["include_sce_sys"]=true}
        else {
            guard AccountID.valid(account) else{throw WorkerError.invalid("Invalid PS5 account ID.")}
            params["account_id"]=account.lowercased()
        }
        if let targetTitle {
            guard operation != .decrypt,SaveOwner.validTitle(targetTitle) else{throw WorkerError.invalid("Invalid target title.")}
            params["target_title_id"]=targetTitle
        }
        return params
    }
    public static func input(file:URL,operation:Operation)throws->Data {
        let limit=WorkerClient.maxInput
        let size=try file.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
        guard size>0,size<=limit else{throw WorkerError.invalid("Local input exceeds the 80 MiB save limit.")}
        let data=try Data(contentsOf:file,options:.mappedIfSafe)
        if operation == .encrypt {
            try SaveOwner.validateEncryptArchive(data)
            var entries:[SaveOwner.HandoffEntry]=[],total=0
            try SaveOwner.visitArchiveFiles(data){name,bytes in
                guard bytes.count<=limit-total else{throw WorkerError.invalid("Expanded local input exceeds 80 MiB.")}
                total+=bytes.count;entries.append(.init(name:name,bytes:bytes))
            }
            return try SaveOwner.storedZIP(entries,limit:limit)
        }
        guard data.count>=0x808,data[0x800..<0x808].elementsEqual("pfsSKKey".utf8) else{throw WorkerError.invalid("Expected a raw encrypted PS5 save image.")}
        return try SaveOwner.storedZIP([.init(name:file.lastPathComponent,bytes:data)],limit:limit+1024)
    }
}
