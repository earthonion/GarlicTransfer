import Foundation
import GarlicCore

/// Resolve a public release asset with no credentials. Stop redirects and
/// only allow the GitHub storage hosts already accepted by signer links.
enum FeatherUpdateDownload {
    static func link(build:AvailableAppBuild)async throws->URL {
        try FeatherImportLink.make(await publicAssetURL(build:build).absoluteString)
    }
    static func liveContainerLink(build:AvailableAppBuild)async throws->URL {
        try LiveContainerImportLink.make(await publicAssetURL(build:build).absoluteString)
    }
    static func publicAssetURL(build:AvailableAppBuild)async throws->URL {
        guard build.runID>0,build.version.build>=105,build.digest != nil else{throw WorkerError.invalid("Invalid public release.")}
        let config=URLSessionConfiguration.ephemeral
        OnlineNetworkSettings.apply(OnlineNetworkSettings.savedProxy,to:config)
        config.httpShouldSetCookies=false;config.httpCookieStorage=nil
        config.urlCache=nil;config.urlCredentialStorage=nil
        config.timeoutIntervalForRequest=20;config.timeoutIntervalForResource=40
        let session=URLSession(configuration:config,delegate:StopRedirect(),delegateQueue:nil)
        defer{session.invalidateAndCancel()}
        let (_,response)=try await session.bytes(for:URLRequest(url:build.downloadURL))
        guard let http=response as? HTTPURLResponse,http.statusCode==302,
            let location=http.value(forHTTPHeaderField:"Location") else {
            throw WorkerError.invalid("Public IPA download unavailable. Open the release on GitHub.")
        }
        return try DirectIPAImportLink.validatedAsset(location)
    }
    private final class StopRedirect:NSObject,URLSessionTaskDelegate,@unchecked Sendable {
        func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping @Sendable(URLRequest?)->Void){completionHandler(nil)}
    }
}
