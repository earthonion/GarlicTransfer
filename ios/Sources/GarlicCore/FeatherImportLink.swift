import Foundation

public enum DirectIPAImportLink {
    /// Only accept GitHub raw release asset storage hosts. Never forward
    /// authenticated API requests, GitHub tokens or arbitrary URLs.
    public static func validatedAsset(_ location:String,allowActions:Bool=false)throws->URL {
        if allowActions {
            let url=try ActionsUpdateCheck.validatedStorageURL(location)
            guard url.absoluteString==location else {throw WorkerError.invalid("Unsupported GitHub Actions address.")}
            return url
        }
        guard let url=URL(string:location),url.scheme=="https",
              let host=url.host?.lowercased(),
              ["release-assets.githubusercontent.com","objects.githubusercontent.com"].contains(host),
              url.user==nil,url.password==nil,url.fragment==nil,
              url.port==nil || url.port==443,
              url.absoluteString==location else {
            throw WorkerError.invalid("GitHub returned an unsupported direct IPA address.")
        }
        return url
    }
}
public enum FeatherImportLink {
    public static func make(_ location:String,allowActions:Bool=false)throws->URL {
        _ = try DirectIPAImportLink.validatedAsset(location,allowActions:allowActions)
        guard let link=URL(string:"feather://install/"+location),
              link.absoluteString=="feather://install/"+location else {
            throw WorkerError.invalid("GitHub returned an unsupported direct IPA address.")
        }
        return link
    }
}
public enum LiveContainerImportLink {
    public static func make(_ location:String,allowActions:Bool=false)throws->URL {
        _ = try DirectIPAImportLink.validatedAsset(location,allowActions:allowActions)
        var components=URLComponents()
        components.scheme="livecontainer";components.host="install"
        // Encode the entire signed URL as one query value, including +, &,
        // percent escapes and equals signs. LiveContainer reads queryItems.
        var allowed=CharacterSet.alphanumerics
        allowed.insert(charactersIn:"-._~")
        guard let encoded=location.addingPercentEncoding(withAllowedCharacters:allowed) else {
            throw WorkerError.invalid("Cannot prepare LiveContainer import link.")
        }
        components.percentEncodedQuery="url="+encoded
        guard let link=components.url,
              URLComponents(url:link,resolvingAgainstBaseURL:false)?.queryItems?.first?.value==location else {
            throw WorkerError.invalid("Cannot prepare LiveContainer import link.")
        }
        return link
    }
}
