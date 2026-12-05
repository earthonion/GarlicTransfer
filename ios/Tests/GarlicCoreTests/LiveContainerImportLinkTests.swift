import XCTest
@testable import GarlicCore

final class LiveContainerImportLinkTests:XCTestCase {
    func testSignedURLRoundTrip()throws {
        let original="https://release-assets.githubusercontent.com/path/file.ipa?sig=a%2Bb+c%3D&name=Garlic%20Transfer.ipa&expires=2026-12-03T23%3A00%3A00Z"
        let link=try LiveContainerImportLink.make(original)
        XCTAssertEqual(link.scheme,"livecontainer")
        XCTAssertEqual(link.host,"install")
        let items=try XCTUnwrap(URLComponents(url:link,resolvingAgainstBaseURL:false)?.queryItems)
        XCTAssertEqual(items.count,1)
        XCTAssertEqual(items.first?.name,"url")
        XCTAssertEqual(items.first?.value,original)
    }
    func testRejectsUntrustedURL() {
        for value in ["http://release-assets.githubusercontent.com/a","https://api.github.com/a","https://evil.example/a","https://user:pass@release-assets.githubusercontent.com/a","https://release-assets.githubusercontent.com/a#fragment","https://release-assets.githubusercontent.com:8080/a"] {
            XCTAssertThrowsError(try LiveContainerImportLink.make(value))
        }
    }
    func testActionsRawLink()throws {
        let raw="https://productionresultssa0.blob.core.windows.net/path/ipa?sig=a%2Bb%3D&se=2026-12-04"
        let link=try LiveContainerImportLink.make(raw,allowActions:true)
        XCTAssertEqual(URLComponents(url:link,resolvingAgainstBaseURL:false)?.queryItems?.first?.value,raw)
        XCTAssertThrowsError(try LiveContainerImportLink.make(raw))
    }
}
