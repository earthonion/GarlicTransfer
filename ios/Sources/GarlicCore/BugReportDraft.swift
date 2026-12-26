import Foundation

/// Explicitly reviewed, redacted logs can prefill the issue within a
/// bounded URL. Oversized reports retain their full text for copy/export.
public struct BugReportDraft:Sendable {
    public let metadata:String
    public let description:String
    public let logs:String?
    public init(metadata:String,description:String,logs:String?=nil) {
        self.metadata=metadata;self.description=description;self.logs=logs
    }
    public var issueBody:String {
        let detail=description.trimmingCharacters(in:.whitespacesAndNewlines)
        let issueDescription=detail.isEmpty ? "<!-- Describe your issue here -->" : detail
        return [
            metadata,
            "### Issue Description\n"+issueDescription,
            "### Additional Information\n<!-- Optional screenshots or redacted logs. Review before posting publicly. -->"
        ].joined(separator:"\n\n")
    }
    public var clipboardBody:String {
        guard let logs,!logs.isEmpty else{return issueBody}
        // Indented code keeps arbitrary log text literal, including backticks.
        let literal=logs.components(separatedBy:"\n").map{"    "+$0}.joined(separator:"\n")
        return issueBody+"\n\nActivity log:\n\n"+literal
    }
    public struct Handoff:Sendable {
        public let url:URL
        public let copyRequired:Bool
        public let logInclusion:LogInclusion
    }
    public enum LogInclusion:Equatable,Sendable {case none,full,excerpt,attachmentOnly}
    private func url(body:String?)->URL? {
        var components=URLComponents()
        components.scheme="https"
        components.host="github.com"
        components.path="/earthonion/GarlicTransfer/issues/new"
        var items=[URLQueryItem(name:"template",value:"bug_report.md"),URLQueryItem(name:"title",value:"[Bug] ")]
        if let body {items.append(URLQueryItem(name:"body",value:body))}
        components.queryItems=items
        return components.url
    }
    public func handoff(maximumURLBytes:Int=6000)->Handoff? {
        func bounded(_ body:String)->URL? {
            guard let candidate=url(body:body),candidate.absoluteString.utf8.count<=maximumURLBytes else{return nil}
            return candidate
        }
        let hasLogs=logs?.isEmpty==false
        if hasLogs,let complete=bounded(clipboardBody) {
            return Handoff(url:complete,copyRequired:false,logInclusion:.full)
        }
        if let logs,!logs.isEmpty {
            // Keep whole recent lines, not an arbitrary byte cut through UTF-8.
            // Check actual encoded URL size, including Markdown and metadata.
            let lines=logs.components(separatedBy:"\n")
            var count=min(30,lines.count)
            while count>0 {
                let recent=lines.suffix(count).map{"    "+$0}.joined(separator:"\n")
                let body=issueBody+"\n\nRecent activity log (excerpt — attach the full .txt file for complete diagnostics):\n\n"+recent
                if let partial=bounded(body) {
                    return Handoff(url:partial,copyRequired:true,logInclusion:.excerpt)
                }
                count/=2
            }
            if let attachment=bounded(issueBody+"\n\nActivity log: attach GarlicTransfer-activity-log.txt using GitHub's file attachment control.") {
                return Handoff(url:attachment,copyRequired:true,logInclusion:.attachmentOnly)
            }
        }
        let inclusion:LogInclusion=hasLogs ? .attachmentOnly : .none
        if let direct=bounded(issueBody) {
            return Handoff(url:direct,copyRequired:hasLogs,logInclusion:inclusion)
        }
        let fallback=BugReportDraft(metadata:metadata,description:"")
        if let prepared=bounded(fallback.issueBody) {
            return Handoff(url:prepared,copyRequired:true,logInclusion:inclusion)
        }
        guard let basic=url(body:nil),basic.absoluteString.utf8.count<=maximumURLBytes else{return nil}
        return Handoff(url:basic,copyRequired:true,logInclusion:inclusion)
    }
}
