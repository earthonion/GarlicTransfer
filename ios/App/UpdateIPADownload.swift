import Foundation
import CryptoKit
import GarlicCore

/// The authenticated API request stops at its redirect. The signed storage
/// URL is downloaded separately, without GitHub credentials or cookies.
private final class UpdateDownloadDelegate:NSObject,URLSessionDownloadDelegate,@unchecked Sendable {
    let limit:Int64
    let progress:@Sendable (Double)async->Void
    init(limit:Int64,progress:@escaping @Sendable (Double)async->Void) {
        self.limit=limit;self.progress=progress
    }
    func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping @Sendable(URLRequest?)->Void){completionHandler(nil)}
    func urlSession(_ session:URLSession,downloadTask:URLSessionDownloadTask,didFinishDownloadingTo location:URL){}
    func urlSession(_ session:URLSession,downloadTask:URLSessionDownloadTask,didWriteData bytesWritten:Int64,totalBytesWritten:Int64,totalBytesExpectedToWrite:Int64) {
        guard totalBytesWritten<=limit,totalBytesExpectedToWrite<=limit else{downloadTask.cancel();return}
        let expected=totalBytesExpectedToWrite>0 ? totalBytesExpectedToWrite : limit
        let fraction=min(0.99,Double(totalBytesWritten)/Double(expected))
        Task {await progress(fraction)}
    }
}
enum UpdateIPADownload {
    static func fetch(build:AvailableAppBuild,token:String?=nil,progress:@escaping @Sendable (Double)async->Void)async throws->URL {
        let limit:Int64=128*1024*1024
        guard build.artifactID>0,build.size>0,build.size<=limit else{throw WorkerError.invalid("Update artifact exceeds the 128 MiB limit.")}
        let configuration=URLSessionConfiguration.ephemeral
        OnlineNetworkSettings.apply(OnlineNetworkSettings.savedProxy,to:configuration)
        configuration.urlCache=nil;configuration.httpCookieStorage=nil;configuration.httpShouldSetCookies=false
        configuration.urlCredentialStorage=nil
        configuration.timeoutIntervalForRequest=30;configuration.timeoutIntervalForResource=180
        let delegate=UpdateDownloadDelegate(limit:limit,progress:progress)
        let session=URLSession(configuration:configuration,delegate:delegate,delegateQueue:nil)
        defer{session.finishTasksAndInvalidate()}
        let url:URL
        if build.isActionsArtifact {
            guard let token,!token.isEmpty else{throw WorkerError.invalid("Add an Actions read-only token first.")}
            url=try await ActionsUpdateCheck.archiveURL(build:build,token:token)
        } else {url=try await FeatherUpdateDownload.publicAssetURL(build:build)}
        try Task.checkCancellation()
        await progress(0)
        // New request, no Authorization header. Redirects remain disabled.
        let (temporary,downloadResponse)=try await session.download(for:URLRequest(url:url))
        defer{try? FileManager.default.removeItem(at:temporary)}
        guard let result=downloadResponse as? HTTPURLResponse,result.statusCode==200 else {
            throw WorkerError.invalid("Artifact download failed. Check for updates and retry.")
        }
        let size=try temporary.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
        guard size>0,Int64(size)==build.size,Int64(size)<=limit else{throw WorkerError.invalid("Downloaded IPA size does not match the release.")}
        try Task.checkCancellation()
        await progress(1)
        let work=Task.detached(priority:.utility) {
            let data=try Data(contentsOf:temporary,options:.mappedIfSafe)
            guard let expected=build.digest else{throw WorkerError.invalid("Release checksum missing.")}
            let actual="sha256:"+SHA256.hash(data:data).map{String(format:"%02x",$0)}.joined()
            guard actual==expected.lowercased() else{throw WorkerError.invalid("Update checksum did not match GitHub. Download discarded.")}
            try Task.checkCancellation()
            return try build.isActionsArtifact ? SaveOwner.updateIPA(data,expected:build.version) : SaveOwner.validateRawUpdateIPA(data)
        }
        let ipa=try await withTaskCancellationHandler(operation:{try await work.value},onCancel:{work.cancel()})
        try Task.checkCancellation()
        let fm=FileManager.default
        let root=fm.urls(for:.documentDirectory,in:.userDomainMask)[0].appendingPathComponent("Updates",isDirectory:true)
        try fm.createDirectory(at:root,withIntermediateDirectories:true)
        let values=try root.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
        guard values.isDirectory==true,values.isSymbolicLink != true else{throw WorkerError.invalid("Updates folder is not a regular directory.")}
        let destination=root.appendingPathComponent(build.version.ipaFilename)
        // Never overwrite an existing file the user may have signed or modified.
        let target=fm.fileExists(atPath:destination.path) ? root.appendingPathComponent(UUID().uuidString+"-"+destination.lastPathComponent) : destination
        try ipa.write(to:target,options:[.atomic,.completeFileProtection])
        return target
    }
}
