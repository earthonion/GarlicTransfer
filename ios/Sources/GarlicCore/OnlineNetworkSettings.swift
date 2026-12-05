import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Network)
import Network
#endif

public enum OnlineNetworkSettings {
    public static let defaultOrigin=URL(string:"https://garlicsaves.com")!
    public static let originKey="onlineWorkerOrigin"
    public static let proxyKey="onlineProxyAddress"
    public static func origin(_ input:String)throws->URL {
        let raw=input.trimmingCharacters(in:.whitespacesAndNewlines)
        guard var parts=URLComponents(string:raw),parts.scheme?.lowercased()=="https",
            let host=parts.host,!host.isEmpty,parts.user==nil,parts.password==nil,
            parts.query==nil,parts.fragment==nil,parts.path.isEmpty || parts.path=="/",
            parts.port.map({(1...65535).contains($0)}) ?? true else {
            throw WorkerError.invalid("Enter an HTTPS server origin, without a path, login or query.")
        }
        parts.scheme="https";parts.host=host.lowercased();parts.path=""
        if parts.port==443 {parts.port=nil}
        guard let url=parts.url else{throw WorkerError.invalid("Invalid server address.")}
        return url
    }
    public static func sameOrigin(_ lhs:URL,_ rhs:URL)->Bool {
        lhs.scheme?.lowercased()==rhs.scheme?.lowercased() &&
        lhs.host?.lowercased()==rhs.host?.lowercased() &&
        (lhs.port ?? 443)==(rhs.port ?? 443)
    }
    public static var savedOrigin:URL {
        (try? origin(UserDefaults.standard.string(forKey:originKey) ?? defaultOrigin.absoluteString)) ?? defaultOrigin
    }
    public struct Proxy:Equatable,Sendable {
        public let scheme:String
        public let host:String
        public let port:UInt16
        public var address:String {
            var c=URLComponents();c.scheme=scheme;c.host=host;c.port=Int(port)
            return c.string ?? ""
        }
    }
    public static func proxy(_ input:String)throws->Proxy? {
        let raw=input.trimmingCharacters(in:.whitespacesAndNewlines)
        if raw.isEmpty{return nil}
        guard let parts=URLComponents(string:raw),let scheme=parts.scheme?.lowercased(),
            ["http","https","socks5"].contains(scheme),
            let host=parts.host,!host.isEmpty,
            let port=parts.port,let number=UInt16(exactly:port),number>0,
            parts.user==nil,parts.password==nil,parts.query==nil,parts.fragment==nil,
            parts.path.isEmpty || parts.path=="/" else {
            throw WorkerError.invalid("Use http://host:port, https://host:port or socks5://host:port, without credentials.")
        }
        return Proxy(scheme:scheme,host:host,port:number)
    }
    public static var savedProxy:Proxy? {
        try? proxy(UserDefaults.standard.string(forKey:proxyKey) ?? "")
    }
    public static func apply(_ proxy:Proxy?,to configuration:URLSessionConfiguration) {
        #if canImport(Network)
        guard let proxy,let port=NWEndpoint.Port(rawValue:proxy.port) else{return}
        let endpoint=NWEndpoint.hostPort(host:NWEndpoint.Host(proxy.host),port:port)
        var value:ProxyConfiguration
        if proxy.scheme=="socks5" {value=ProxyConfiguration(socksv5Proxy:endpoint)}
        else {value=ProxyConfiguration(httpCONNECTProxy:endpoint,tlsOptions:proxy.scheme=="https" ? NWProtocolTLS.Options() : nil)}
        value.allowFailover=false
        configuration.proxyConfigurations=[value]
        #endif
    }
}
