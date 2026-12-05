import Foundation
import XCTest
@testable import GarlicCore

final class FeatherImportLinkTests:XCTestCase {
    func testSignedURLIsPreserved()throws {
        let url="https://release-assets.githubusercontent.com/github-production-release-asset/123/file?sig=a%2Bb%3D&se=2026-12-03T18%3A00%3A00Z"
        XCTAssertEqual(try FeatherImportLink.make(url).absoluteString,"feather://install/"+url)
    }
    func testRejectsUntrustedHostsAndCredentials() {
        for url in [
            "http://release-assets.githubusercontent.com/file",
            "https://api.github.com/repos/private/releases/assets/1",
            "https://release-assets.githubusercontent.com.evil.test/file",
            "https://secret@release-assets.githubusercontent.com/file",
            "https://release-assets.githubusercontent.com/file#fragment"
        ] {XCTAssertThrowsError(try FeatherImportLink.make(url))}
    }
    func testActionsRawLink()throws {
        let raw="https://productionresultssa0.blob.core.windows.net/path/ipa?sig=a%2Bb%3D&se=2026-12-04"
        XCTAssertEqual(try FeatherImportLink.make(raw,allowActions:true).absoluteString,"feather://install/"+raw)
        XCTAssertThrowsError(try FeatherImportLink.make(raw))
        XCTAssertThrowsError(try FeatherImportLink.make("https://api.github.com/token",allowActions:true))
    }
}
