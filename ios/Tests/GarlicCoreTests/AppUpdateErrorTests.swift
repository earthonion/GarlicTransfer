import XCTest
@testable import GarlicCore

final class AppUpdateErrorTests:XCTestCase {
    func testPublicReleaseDispatchRequest()throws {
        for type in [PublicReleaseType.stable,.prerelease] {
            let request=try ActionsUpdateCheck.publicReleaseRequest(type,token:"test-token")
            XCTAssertEqual(request.url?.absoluteString,"https://api.github.com/repos/earthonion/GarlicTransfer/actions/workflows/ios.yml/dispatches")
            XCTAssertEqual(request.httpMethod,"POST")
            XCTAssertEqual(request.value(forHTTPHeaderField:"Authorization"),"Bearer test-token")
            let body=try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String:Any])
            XCTAssertEqual(body["ref"] as? String,"main")
            XCTAssertEqual((body["inputs"] as? [String:String])?["release_type"],type.rawValue)
        }
        XCTAssertThrowsError(try ActionsUpdateCheck.publicReleaseRequest(.stable,token:""))
        XCTAssertThrowsError(try ActionsUpdateCheck.publicReleaseRequest(.stable,token:"bad\nvalue"))
    }
    func testPublishingPermissionProbeCannotPublish()throws {
        let request=try ActionsUpdateCheck.publishingPermissionRequest(token:"test-token")
        XCTAssertEqual(request.url?.absoluteString,"https://api.github.com/repos/earthonion/GarlicTransfer/actions/workflows/publishing-permission.yml/dispatches")
        XCTAssertEqual(request.httpMethod,"POST")
        XCTAssertEqual(request.value(forHTTPHeaderField:"Authorization"),"Bearer test-token")
        let body=try XCTUnwrap(JSONSerialization.jsonObject(with:XCTUnwrap(request.httpBody)) as? [String:Any])
        XCTAssertEqual(body["ref"] as? String,"main")
        XCTAssertEqual(body["inputs"] as? [String:String],[:])
        XCTAssertThrowsError(try ActionsUpdateCheck.publishingPermissionRequest(token:""))
    }
    func testRateLimitAndPermissionErrors() {
        func message(_ code:Int,_ remaining:String?=nil,_ retry:String?=nil,_ secondary:Bool=false)->String {
            AppUpdateCheck.failureMessage(status:code,stage:"workflow runs",rateRemaining:remaining,retryAfter:retry,secondaryLimit:secondary)
        }
        XCTAssertTrue(message(403,"0").contains("rate limit"))
        XCTAssertTrue(message(403,"12","30").contains("rate limit"))
        XCTAssertTrue(message(403,nil,nil,true).contains("rate limit"))
        XCTAssertTrue(message(429).contains("rate limit"))
        XCTAssertTrue(message(403,"12").contains("Actions read-only"))
        XCTAssertTrue(message(404).contains("HTTP 404"))
        XCTAssertTrue(message(401).contains("expired"))
    }
}
