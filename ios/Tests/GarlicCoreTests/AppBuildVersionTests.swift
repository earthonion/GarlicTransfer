import XCTest
@testable import GarlicCore

final class AppBuildVersionTests:XCTestCase {
    func testProjectReleaseNamesItsBuild() throws {
        XCTAssertEqual(AppBuildVersion(release:"0.6.4")?.build,6040)
        XCTAssertNil(AppBuildVersion(release:"0.6"))
        XCTAssertNil(AppBuildVersion(release:"0.06.4"))
        let digest="sha256:"+String(repeating:"a",count:64)
        func release(_ version:String,_ name:String,draft:Bool=false,digest:String)->[String:Any] {
            ["tag_name":"v"+version,"draft":draft,"prerelease":false,"name":version,"body":"","assets":[["id":7,"name":name,"state":"uploaded","digest":digest,"size":900]]]
        }
        let list=[release("0.6.5","GarlicTransfer-iOS-0.6.5.ipa",draft:true,digest:digest),release("0.6.4","GarlicTransfer-iOS-0.6.4.ipa",digest:digest),
                  release("0.6.6","another.ipa",digest:digest),release("0.6.7","GarlicTransfer-iOS-0.6.7.ipa",digest:"md5:1"),release("0.6.3","GarlicTransfer-iOS-0.6.3.ipa",digest:digest)]
        let latest=try XCTUnwrap(AppUpdateCheck.latestProjectBuild(JSONSerialization.data(withJSONObject:list)))
        XCTAssertEqual(latest.version,AppBuildVersion(version:"0.6.4",build:6040))
        XCTAssertEqual(latest.downloadURL.path,"/earthonion/GarlicTransfer/releases/download/v0.6.4/GarlicTransfer-iOS-0.6.4.ipa")
        XCTAssertEqual(InstalledReleaseStatus.resolve(installed:AppBuildVersion(version:"0.4.31",build:590),latest:latest),.outdated)
        XCTAssertEqual(InstalledReleaseStatus.resolve(installed:latest.version,latest:latest),.current)
    }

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
        let project=Data("MARKETING_VERSION: 0.4.23\nCURRENT_PROJECT_VERSION: 112\nGARLIC_CI_BUILD_OFFSET: 88\n".utf8)
        let first=try XCTUnwrap(ActionsUpdateCheck.versionFromProject(project,runNumber:24))
        let next=try XCTUnwrap(ActionsUpdateCheck.versionFromProject(project,runNumber:25))
        XCTAssertEqual(first.build,112)
        XCTAssertEqual(next.build,113)
        XCTAssertEqual(first.ipaFilename,"GarlicTransfer-iOS-0.4.23.ipa")
        let prereleaseDevelopment=try XCTUnwrap(AppBuildVersion(version:"0.4.151",build:111))
        // The developer marketing version is intentionally reset for the first public release.
        XCTAssertLessThan(first,prereleaseDevelopment)
        let nextPublic=try XCTUnwrap(AppBuildVersion(version:"0.4.24",build:114))
        XCTAssertLessThan(next,nextPublic)
        XCTAssertEqual(InstalledReleaseStatus.resolve(installed:prereleaseDevelopment,latest:nil),.unknown)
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
