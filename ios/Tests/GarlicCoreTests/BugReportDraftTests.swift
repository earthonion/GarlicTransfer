import Foundation
import XCTest
@testable import GarlicCore

final class BugReportDraftTests:XCTestCase {
    func testIssueBodyPreservesSectionSeparators() {
        let draft=BugReportDraft(metadata:"Device: iPhone",description:"  Problem  ")
        XCTAssertEqual(draft.issueBody,"Device: iPhone\n\n### Issue Description\nProblem\n\n### Additional Information\n<!-- Optional screenshots or redacted logs. Review before posting publicly. -->")
        XCTAssertTrue(BugReportDraft(metadata:"Device: iPhone",description:" ").issueBody.contains("### Issue Description\n<!-- Describe your issue here -->"))
    }
    func testShortDescriptionPrefillsWithoutClipboard()throws {
        let draft=BugReportDraft(metadata:"Device: iPhone",description:"Error & retry")
        let handoff=try XCTUnwrap(draft.handoff())
        XCTAssertFalse(handoff.copyRequired)
        let components=try XCTUnwrap(URLComponents(url:handoff.url,resolvingAgainstBaseURL:false))
        XCTAssertEqual(components.host,"github.com")
        XCTAssertEqual(components.path,"/earthonion/GarlicTransfer/issues/new")
        XCTAssertEqual(components.queryItems?.first{$0.name=="body"}?.value,draft.issueBody)
    }
    func testShortReviewedLogsPrefillAllLines()throws {
        let log="line one\n```\nline two"
        let draft=BugReportDraft(metadata:"Device: iPhone",description:"Problem",logs:log)
        let handoff=try XCTUnwrap(draft.handoff())
        XCTAssertFalse(handoff.copyRequired)
        XCTAssertEqual(handoff.logInclusion,.full)
        let body=URLComponents(url:handoff.url,resolvingAgainstBaseURL:false)?.queryItems?.first{$0.name=="body"}?.value
        XCTAssertEqual(body,draft.clipboardBody)
        XCTAssertTrue(body?.contains("    line one\n    ```\n    line two") ?? false)
    }
    func testLargeLogPrefillsRecentWholeLinesAndKeepsFullCopy()throws {
        let lines=(1...300).map{"Line \($0): "+String(repeating:"故障 & ",count:20)}
        let draft=BugReportDraft(metadata:"Device: iPhone",description:"Problem",logs:lines.joined(separator:"\n"))
        let handoff=try XCTUnwrap(draft.handoff())
        XCTAssertTrue(handoff.copyRequired)
        XCTAssertEqual(handoff.logInclusion,.excerpt)
        XCTAssertLessThanOrEqual(handoff.url.absoluteString.utf8.count,6000)
        let body=try XCTUnwrap(URLComponents(url:handoff.url,resolvingAgainstBaseURL:false)?.queryItems?.first{$0.name=="body"}?.value)
        XCTAssertTrue(body.contains(lines[299]))
        XCTAssertFalse(body.contains(lines[0]))
        XCTAssertTrue(body.contains("excerpt"))
        XCTAssertTrue(draft.clipboardBody.contains(lines[0]))
    }
    func testSingleOversizedLogLineRequiresAttachment()throws {
        let draft=BugReportDraft(metadata:"Device: iPhone",description:"Problem",logs:String(repeating:"x",count:10000))
        let handoff=try XCTUnwrap(draft.handoff())
        XCTAssertEqual(handoff.logInclusion,.attachmentOnly)
        XCTAssertTrue(handoff.copyRequired)
        XCTAssertLessThanOrEqual(handoff.url.absoluteString.utf8.count,6000)
    }
    func testLongUnicodeDescriptionUsesClipboardWithoutTruncation()throws {
        let description=String(repeating:"故障 & ",count:3000)
        let draft=BugReportDraft(metadata:"Device: iPad",description:description)
        let handoff=try XCTUnwrap(draft.handoff())
        XCTAssertTrue(handoff.copyRequired)
        XCTAssertLessThanOrEqual(handoff.url.absoluteString.utf8.count,6000)
        XCTAssertTrue(draft.clipboardBody.contains(description.trimmingCharacters(in:.whitespacesAndNewlines)))
        XCTAssertFalse(handoff.url.absoluteString.contains("%E6%95%85"))
    }
    func testOversizeMetadataFallsBackToBlankTemplate()throws {
        let draft=BugReportDraft(metadata:String(repeating:"a",count:7000),description:"Problem")
        let handoff=try XCTUnwrap(draft.handoff())
        XCTAssertTrue(handoff.copyRequired)
        XCTAssertNil(URLComponents(url:handoff.url,resolvingAgainstBaseURL:false)?.queryItems?.first{$0.name=="body"})
    }
}
