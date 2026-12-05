import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum WorkerError: Error, LocalizedError {
    case invalid(String), http(Int, String), ambiguousSubmission, submissionUnconfirmed(String), expired
    public var errorDescription: String? {
        switch self {
        case .invalid(let reason): return reason
        case .http(let code, let reason): return "GarlicSaves HTTP \(code): \(reason)"
        case .ambiguousSubmission: return "Job submission could not be confirmed. Check the GarlicSaves dashboard before retrying, the server may have accepted it."
        case .submissionUnconfirmed(let detail): return "Job submission unconfirmed (\(detail)). Check GarlicSaves dashboard before retrying."
        case .expired: return "Operation timed out. A known job can be resumed without submitting it again."
        }
    }
}
public enum Operation: String, Codable, CaseIterable, Sendable { case decrypt, encrypt, resign }
public struct Job: Codable, Equatable, Sendable {
    public let job_id: String
    public let job_token: String?
    public init(job_id: String, job_token: String?) { self.job_id = job_id; self.job_token = job_token }
}
public struct DeviceCode: Decodable, Sendable {
    public let device_code: String
    public let user_code: String
    public let verification_uri: URL
    public let expires_in: Int?
    public let interval: Int?
}
public struct Credentials: Codable, Sendable {
    public let worker_key: String
    public let installation_id: String
    public let username: String?
    // Optional account metadata; older servers and stored credentials remain compatible.
    public let supporter:Bool?
    public let supporter_until:String?
    public init(worker_key:String,installation_id:String,username:String?,supporter:Bool?=nil,supporter_until:String?=nil) {
        self.worker_key=worker_key;self.installation_id=installation_id;self.username=username
        self.supporter=supporter;self.supporter_until=supporter_until
    }
    public func activePriority(at now:Date=Date())->Bool {
        guard supporter==true,let expiration=supporter_until,!installation_id.isEmpty else{return false}
        let formatter=ISO8601DateFormatter()
        let date=formatter.date(from:expiration) ?? {
            formatter.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
            return formatter.date(from:expiration)
        }()
        return date.map{$0>now} ?? false
    }
}
public struct JobStatus: Decodable, Sendable {
    public let status: String
    public let queue_position: Int?
    public let queue_total: Int?
    public let error: String?
}
public enum RetryPolicy {
    public static func recoverable(_ status: Int) -> Bool { [408,429,500,502,503,504,520,521,522,523,524].contains(status) }
    public static func delay(attempt: Int, retryAfter: String?, now: Date = Date()) -> TimeInterval {
        if let raw = retryAfter {
            if let seconds = Double(raw), seconds.isFinite, seconds >= 0 { return max(1, seconds) }
            let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(secondsFromGMT: 0); f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
            if let date = f.date(from: raw) { return max(1, date.timeIntervalSince(now)) }
        }
        return min(30, pow(2, Double(max(0, min(attempt, 8)))))
    }
}
public enum AccountID {
    /// Limit typed or pasted text without changing byte order or filtering
    /// invalid hexadecimal characters. Existing validation still applies.
    public static func limitedInput(_ value:String)->String {String(value.prefix(16))}
    public static func valid(_ value: String) -> Bool { value.utf8.count == 16 && value.utf8.allSatisfy { (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) } }
    public static func reversed(_ value: String) -> String? {
        guard valid(value) else { return nil }; let bytes = Array(value.lowercased())
        return stride(from: 14, through: 0, by: -2).map { String(bytes[$0...($0+1)]) }.joined()
    }
}
public struct ConsoleInfo: Equatable, Sendable {
    public let name: String, hostID: String, firmware: String

    /// Discovery does not report whether the owner renamed the console.
    /// Treat the known PS5-number default pattern as generated, not verified.
    public static func privacyDisplayName(_ name:String,enabled:Bool)->String {
        guard enabled else{return name}
        let trimmed=name.trimmingCharacters(in:.whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed.range(of:#"^PS5(?:[-_ ]*[0-9]+)?$"#,options:[.regularExpression,.caseInsensitive]) != nil {
            return "PS5"
        }
        return name
    }
    // Desktop and mobile source servers intentionally advertise host-type
    // PS5 for the console's receiver. They are not physical consoles.
    public static func isTransferSource(hostID:String,name:String = "")->Bool {
        let normalizedID=hostID.lowercased().filter{$0.isHexDigit}
        let normalizedName=name.lowercased().filter{$0.isLetter || $0.isNumber}
        return normalizedID=="020000000001" || normalizedName.contains("garlictransfer")
    }
    public static func parse(_ text: String) -> ConsoleInfo? {
        guard text.hasPrefix("HTTP/1.1") else { return nil }
        var fields: [String:String] = [:]
        for line in text.split(whereSeparator: \.isNewline) {
            let pair = line.split(separator: ":", maxSplits: 1)
            if pair.count == 2 { fields[String(pair[0]).lowercased().trimmingCharacters(in: .whitespaces)] = String(pair[1]).trimmingCharacters(in: .whitespaces) }
        }
        guard fields["host-type"] == "PS5", let id = fields["host-id"], !id.isEmpty else { return nil }
        let name=fields["host-name"] ?? "PS5"
        guard !isTransferSource(hostID:id,name:name) else{return nil}
        return ConsoleInfo(name:name,hostID:id,firmware:fields["system-version"] ?? "unknown")
    }
}
private final class NoRedirect: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}
public final class WorkerClient: @unchecked Sendable {
    private let session: URLSession
    private let origin:URL
    private let localDeriver:(@Sendable (Data,Data,Date) async throws -> DerivedKeys)?
    public static let maxInput = 80 * 1024 * 1024
    public init(origin:URL=OnlineNetworkSettings.defaultOrigin,proxy:OnlineNetworkSettings.Proxy?=nil,localDeriver:(@Sendable (Data,Data,Date) async throws -> DerivedKeys)?=nil) {
        self.origin=origin;self.localDeriver=localDeriver
        let config = URLSessionConfiguration.ephemeral; config.timeoutIntervalForRequest = 60; config.timeoutIntervalForResource = 180; config.httpCookieStorage = nil; config.urlCache = nil
        config.urlCredentialStorage=nil
        OnlineNetworkSettings.apply(proxy,to:config)
        session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }
    deinit {session.invalidateAndCancel()}
    public func testConnection()async throws {
        var req=request("api/v1/jobs")
        req.timeoutInterval=15
        let (_,http)=try await raw(req)
        guard (200..<300).contains(http.statusCode) || [401,403].contains(http.statusCode) else {
            throw WorkerError.invalid("Server connection returned HTTP \(http.statusCode).")
        }
    }
    private func request(_ path: String, method: String = "GET", key: String? = nil, token: String? = nil) -> URLRequest {
        var req = URLRequest(url: origin.appendingPathComponent(path)); req.httpMethod = method
        if let key { req.setValue(key, forHTTPHeaderField: "X-Worker-Key") }; if let token { req.setValue(token, forHTTPHeaderField: "X-Job-Token") }
        return req
    }
    private func jsonPost(_ path: String, fields: [String:String]) throws -> URLRequest {
        var req = request(path, method: "POST"); req.setValue("application/json", forHTTPHeaderField: "Content-Type"); req.httpBody = try JSONSerialization.data(withJSONObject: fields); return req
    }
    private func raw(_ req: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw WorkerError.invalid("Missing HTTP response") }; return (data, http)
    }
    private func check(_ data: Data, _ http: HTTPURLResponse) throws {
        guard (200..<300).contains(http.statusCode) else {
            let decoded = (try? JSONSerialization.jsonObject(with: data)) as? [String:Any]
            let reason = (decoded?["error"] as? String).map { String($0.prefix(180)) } ?? "Server request failed"
            throw WorkerError.http(http.statusCode, reason)
        }
    }
    public func accountStatus(key:String) async throws -> GarlicSavesAccount {
        guard !key.isEmpty else{throw WorkerError.invalid("Authorize GarlicSaves first")}
        var req=request("api/v1/account",key:key)
        req.timeoutInterval=12
        req.setValue("application/json",forHTTPHeaderField:"Accept")
        req.cachePolicy = .reloadIgnoringLocalCacheData
        let (data,http)=try await raw(req)
        // Never log the response body or worker key.
        guard (200..<300).contains(http.statusCode) else {
            throw WorkerError.http(http.statusCode,"Account status unavailable")
        }
        guard data.count<=65536 else{throw WorkerError.invalid("Invalid GarlicSaves account response")}
        let result=try JSONDecoder().decode(GarlicSavesAccount.self,from:data)
        guard !result.username.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
              result.username.utf8.count<=512,
              result.supporter_until==nil || GarlicSavesAccount.date(result.supporter_until) != nil,
              result.next_renewal==nil || GarlicSavesAccount.date(result.next_renewal) != nil else {
            throw WorkerError.invalid("Invalid GarlicSaves account response")
        }
        return result
    }
    public func authorize() async throws -> DeviceCode {
        let (data,http) = try await raw(jsonPost("api/v1/device/code", fields: ["name":"GarlicTransfer iOS"]))
        try check(data,http); let code = try JSONDecoder().decode(DeviceCode.self, from: data)
        guard OnlineNetworkSettings.sameOrigin(code.verification_uri,origin), code.verification_uri.user==nil,code.verification_uri.password==nil, !code.device_code.isEmpty, !code.user_code.isEmpty else { throw WorkerError.invalid("Invalid authorization link or code") }; return code
    }
    public func waitForAuthorization(_ code: DeviceCode) async throws -> Credentials {
        let deadline = Date().addingTimeInterval(TimeInterval(max(1, min(600, code.expires_in ?? 600))))
        let interval = TimeInterval(max(3, code.interval ?? 3)); var wait = interval
        while Date().addingTimeInterval(wait) < deadline {
            try await Task.sleep(for: .seconds(wait)); try Task.checkCancellation()
            let (data,http) = try await raw(jsonPost("api/v1/device/token", fields: ["device_code": code.device_code]))
            if http.statusCode == 202 { wait = interval; continue }
            if RetryPolicy.recoverable(http.statusCode) { wait = max(interval, RetryPolicy.delay(attempt: 2, retryAfter: http.value(forHTTPHeaderField: "Retry-After"))); continue }
            try check(data,http); let result = try JSONDecoder().decode(Credentials.self, from: data)
            guard !result.worker_key.isEmpty, !result.installation_id.isEmpty else { throw WorkerError.invalid("Missing authorization credentials") }; return result
        }
        throw WorkerError.expired
    }
    public static func multipart(operation: Operation, account: String, filename: String, input: Data, boundary: String) throws -> Data {
        guard !input.isEmpty, input.count <= maxInput else { throw WorkerError.invalid("Select one nonempty input up to 80 MiB. Larger and chunked uploads are not supported in this prototype.") }
        if operation != .decrypt && !AccountID.valid(account) { throw WorkerError.invalid("Enter exactly 16 hexadecimal Account ID characters.") }
        var fields = [("operation",operation.rawValue),("platform","ps5")]
        if operation == .decrypt { fields.append(("include_sce_sys","true")) } else { fields.append(("account_id",account.lowercased())) }
        let safeName = filename.replacingOccurrences(of: "[\\\"\\r\\n/\\\\]", with: "_", options: .regularExpression)
        var body = Data(); func add(_ s: String) { body.append(contentsOf: s.utf8) }
        for (name,value) in fields { add("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n") }
        add("--\(boundary)\r\nContent-Disposition: form-data; name=\"files\"; filename=\"\(safeName)\"\r\nContent-Type: application/octet-stream\r\n\r\n"); body.append(input); add("\r\n--\(boundary)--\r\n"); return body
    }
    public func submit(operation: Operation, account: String, file: URL, key: String) async throws -> Job {
        let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size > 0, size <= Self.maxInput else { throw WorkerError.invalid("Input must be between 1 byte and 80 MiB") }
        let boundary = "GarlicIOS-\(UUID().uuidString)"; var req = request("api/v1/jobs", method: "POST", key: key)
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        req.httpBody = try Self.multipart(operation: operation, account: account, filename: file.lastPathComponent, input: Data(contentsOf: file), boundary: boundary)
        // Never automatically repeat a POST whose outcome is unknown.
        let data: Data, http: HTTPURLResponse
        do { (data,http) = try await raw(req) } catch {
            if Task.isCancelled { throw CancellationError() }
            throw WorkerError.submissionUnconfirmed("transport error \((error as NSError).code)")
        }
        if http.statusCode == 429 {throw WorkerSubmissionRateLimit(header:http.value(forHTTPHeaderField:"Retry-After"))}
        if http.statusCode >= 500 || http.statusCode == 408 { throw WorkerError.submissionUnconfirmed("HTTP \(http.statusCode)") }
        try check(data,http)
        return try Self.decodeCreatedJob(data,status:http.statusCode)
    }
    // Job IDs are opaque server identifiers, not necessarily UUIDs. Limit to
    // a single URL-safe path segment, with no escaping or normalization.
    public static func validJob(_ id: String) -> Bool {
        let bytes=id.utf8
        return (1...128).contains(bytes.count) && bytes.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0==45 || $0==95
        }
    }
    public static func decodeCreatedJob(_ data:Data,status:Int) throws -> Job {
        guard let object=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else {
            throw WorkerError.submissionUnconfirmed("HTTP \(status), response is not a JSON object")
        }
        guard let id=object["job_id"] as? String else {
            throw WorkerError.submissionUnconfirmed("HTTP \(status), missing string job_id")
        }
        guard validJob(id) else {
            throw WorkerError.submissionUnconfirmed("HTTP \(status), unsupported job ID format, length \(id.utf8.count)")
        }
        let token:String?
        if let raw=object["job_token"], !(raw is NSNull) {
            guard let value=raw as? String,value.utf8.count<=4096,
                !value.utf8.contains(where:{$0<32 || $0==127}) else {
                throw WorkerError.submissionUnconfirmed("HTTP \(status), invalid job token format")
            }
            token=value.isEmpty ? nil : value
        } else { token=nil }
        return Job(job_id:id,job_token:token)
    }
    private func jobRequest(_ job: Job, key: String, result: Bool = false) throws -> URLRequest {
        guard Self.validJob(job.job_id) else { throw WorkerError.invalid("Invalid job ID") }
        return request("api/v1/jobs/\(job.job_id)\(result ? "/result" : "")", key: key, token: job.job_token)
    }
    private func retryGet(_ req: URLRequest, deadline: Date, onTransientHTTP: @escaping @Sendable (Int) async -> Void = {_ in}, report: @escaping @Sendable (String) async -> Void) async throws -> Data {
        for attempt in 0...5 {
            try Task.checkCancellation(); guard Date() < deadline else { throw WorkerError.expired }
            var retryAfter: String? = nil; var message = "Network connection lost"
            do {
                let (data,http) = try await raw(req)
                if (200..<300).contains(http.statusCode) { return data }
                if RetryPolicy.recoverable(http.statusCode) {await onTransientHTTP(http.statusCode)}
                if !RetryPolicy.recoverable(http.statusCode) || attempt == 5 { try check(data,http) }
                retryAfter = http.value(forHTTPHeaderField: "Retry-After"); message = "HTTP \(http.statusCode)"
            } catch let e as WorkerError { throw e } catch let e as URLError {
                guard !Task.isCancelled, [.timedOut,.networkConnectionLost,.notConnectedToInternet,.cannotConnectToHost,.cannotFindHost,.dnsLookupFailed].contains(e.code), attempt < 5 else { throw e }
            }
            let delay = RetryPolicy.delay(attempt: attempt, retryAfter: retryAfter)
            guard Date().addingTimeInterval(delay) < deadline else { throw WorkerError.expired }
            await report("\(message) — retrying known job in \(Int(delay.rounded(.up))) seconds")
            try await Task.sleep(for: .seconds(delay))
        }
        throw WorkerError.expired
    }
    public func finish(job: Job, key: String, onTransientHTTP: @escaping @Sendable (Int) async -> Void = {_ in}, report: @escaping @Sendable (String) async -> Void) async throws -> Data {
        let deadline = Date().addingTimeInterval(30*60)
        while Date() < deadline {
            let data = try await retryGet(jobRequest(job,key:key), deadline: deadline, onTransientHTTP:onTransientHTTP, report: report)
            let status = try JSONDecoder().decode(JobStatus.self, from: data)
            if status.status == "failed" { throw WorkerError.invalid(status.error ?? "Worker job failed") }
            if status.status == "done" {
                await report("Downloading result")
                let zip = try await retryGet(jobRequest(job,key:key,result:true), deadline: deadline, onTransientHTTP:onTransientHTTP, report: report)
                guard zip.count > 4, Array(zip.prefix(4)) == [80,75,3,4] else { throw WorkerError.invalid("Result is not a nonempty ZIP archive") }
                return zip
            }
            guard ["queued","running"].contains(status.status) else { throw WorkerError.invalid("Unexpected worker status: \(status.status)") }
            await report(status.queue_position.map { "Queued \($0) of \(status.queue_total ?? 0)" } ?? status.status)
            try await Task.sleep(for: .seconds(2))
        }
        throw WorkerError.expired
    }

    public struct DerivedKeys: Sendable {
        public let receiveKey: Data
        public let sendKey: Data
        public let receiveNonce: Data
        public let sendNonce: Data
        public init(receiveKey:Data,sendKey:Data,receiveNonce:Data,sendNonce:Data){self.receiveKey=receiveKey;self.sendKey=sendKey;self.receiveNonce=receiveNonce;self.sendNonce=sendNonce}
    }
    public func derivePairingKeys(client:Data,server:Data,key:String,deadline:Date,report:@escaping @Sendable (String) async -> Void) async throws -> DerivedKeys {
        guard client.count==16,server.count==16,Date()<deadline else { throw WorkerError.invalid("Invalid pairing handshake") }
        if let localDeriver {await report("Deriving keys on local JB PS5…");return try await localDeriver(client,server,deadline)}
        let boundary="GarlicPair-\(UUID().uuidString)"
        let fields=[("operation","ppr_derive"),("client_value",client.map{String(format:"%02x",Int($0))}.joined()),("server_value",server.map{String(format:"%02x",Int($0))}.joined())]
        var body=Data()
        for (name,value) in fields { body.append(contentsOf:"--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8) }
        body.append(contentsOf:"--\(boundary)--\r\n".utf8)
        var req=request("api/v1/jobs",method:"POST",key:key)
        req.setValue("multipart/form-data; boundary=\(boundary)",forHTTPHeaderField:"Content-Type")
        req.httpBody=body
        let data:Data,http:HTTPURLResponse
        await report("Submitting pairing derivation…")
        do { (data,http)=try await raw(req) } catch {
            if Task.isCancelled { throw CancellationError() }
            throw WorkerError.submissionUnconfirmed("pairing transport error \((error as NSError).code)")
        }
        if http.statusCode>=500 || http.statusCode==408 { throw WorkerError.submissionUnconfirmed("pairing HTTP \(http.statusCode)") }
        try check(data,http)
        let job=try Self.decodeCreatedJob(data,status:http.statusCode)
        await report("Pairing job accepted. Waiting for session keys…")
        while Date()<deadline {
            try Task.checkCancellation()
            let response=try await retryGet(jobRequest(job,key:key),deadline:deadline,report:report)
            let state=try JSONDecoder().decode(JobStatus.self,from:response)
            if state.status=="failed" { throw WorkerError.invalid("Pairing key derivation failed.") }
            if state.status=="done" {
                await report("Pairing job complete. Receiving session keys…")
                let output=try await retryGet(jobRequest(job,key:key,result:true),deadline:deadline,report:report)
                guard let dict=try JSONSerialization.jsonObject(with:output) as? [String:Any] else { throw WorkerError.invalid("Invalid pairing key response") }
                func field(_ name:String,_ length:Int) throws -> Data {
                    guard let hex=dict[name] as? String,hex.utf8.count==length*2,
                        let bytes=PairingWire.hexBytes(hex),bytes.count==length else { throw WorkerError.invalid("Invalid derived key format") }
                    return bytes
                }
                return try DerivedKeys(receiveKey:field("key1",16),sendKey:field("key2",16),receiveNonce:field("nonce1",4),sendNonce:field("nonce2",4))
            }
            guard ["queued","running"].contains(state.status) else { throw WorkerError.invalid("Unexpected derivation status") }
            await report(state.queue_position.map{"Derivation queued: \($0) of \(state.queue_total ?? 0)"} ?? "Deriving session keys…")
            try await Task.sleep(for:.seconds(1))
        }
        throw WorkerError.expired
    }
}
