import XCTest
@testable import GarlicCore

final class AppBuildVersionTests:XCTestCase {
    func testNumericVersionAndBuildOrder()throws {
        let old=try XCTUnwrap(AppBuildVersion(version:"0.4.9",build:20))
        let newer=try XCTUnwrap(AppBuildVersion(version:"0.4.10",build:21))
        XCTAssertLessThan(old,newer)
        XCTAssertLessThan(newer,try XCTUnwrap(AppBuildVersion(version:"0.4.10",build:22)))
    }
    func testVersionOnlyIPAName()throws {
        let parsed=try XCTUnwrap(AppBuildVersion(ipaFilename:"GarlicTransfer-iOS-0.4.97.ipa",build:108))
        XCTAssertEqual(parsed.ipaFilename,"GarlicTransfer-iOS-0.4.97.ipa")
        XCTAssertNil(AppBuildVersion(ipaFilename:"GarlicTransfer-iOS-00.4.97.ipa",build:108))
        XCTAssertNil(AppBuildVersion(ipaFilename:"GarlicTransfer-iOS-0.4.97.ipa.sha256",build:108))
        XCTAssertNil(AppBuildVersion(ipaFilename:"GarlicTransfer-iOS-0.4.97.ipa",build:0))
    }
    func testAutomaticActionsBuildNumbers()throws {
        let project=Data("MARKETING_VERSION: 0.4.100\nCURRENT_PROJECT_VERSION: 112\nGARLIC_CI_BUILD_OFFSET: 88\n".utf8)
        let first=try XCTUnwrap(ActionsUpdateCheck.versionFromProject(project,runNumber:24))
        let next=try XCTUnwrap(ActionsUpdateCheck.versionFromProject(project,runNumber:25))
        XCTAssertEqual(first.build,112)
        XCTAssertEqual(next.build,113)
        XCTAssertLessThan(first,next)
        XCTAssertEqual(first.ipaFilename,next.ipaFilename)
        XCTAssertNil(ActionsUpdateCheck.versionFromProject(project))
        XCTAssertNil(ActionsUpdateCheck.versionFromProject(project,runNumber:23))
        XCTAssertNil(ActionsUpdateCheck.versionFromProject(project,runNumber:Int.max))
        let legacy=Data("MARKETING_VERSION: 0.4.100\nCURRENT_PROJECT_VERSION: 111\n".utf8)
        XCTAssertEqual(ActionsUpdateCheck.versionFromProject(legacy,runNumber:23)?.build,111)
    }
    func testArtifactNames() {
        XCTAssertEqual(AppBuildVersion(artifact:"GarlicTransfer-iOS-prototype-unsigned-v0.4.26-b37"),AppBuildVersion(version:"0.4.26",build:37))
        XCTAssertNil(AppBuildVersion(artifact:"GarlicTransfer-iOS-prototype-unsigned"))
        XCTAssertNil(AppBuildVersion(artifact:"GarlicTransfer-iOS-prototype-unsigned-v0.4.x-b37"))
        XCTAssertNil(AppBuildVersion(version:"0.4",build:37))
        XCTAssertNil(AppBuildVersion(version:"0.4.26",build:0))
    }
}
