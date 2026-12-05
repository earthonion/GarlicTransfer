import Foundation
import XCTest
@testable import GarlicCore

final class PublicUpdateTests:XCTestCase {
    func testPublicReleaseSelection()throws {
        let digest="sha256:"+String(repeating:"a",count:64)
        func release(_ build:Int,_ run:Int,_ draft:Bool=false,_ hash:String?=nil)->[String:Any] {
            ["tag_name":"ios-build-\(run)","draft":draft,"assets":[["id":run,"name":"GarlicTransfer-iOS-prototype-unsigned-v0.4.94-b\(build).ipa","state":"uploaded","digest":hash ?? digest,"size":1024]]]
        }
        let data=try JSONSerialization.data(withJSONObject:[release(104,1),release(105,2),release(106,3,true),release(107,4,false,"invalid")])
        let result=try XCTUnwrap(AppUpdateCheck.latestPublicBuild(data))
        XCTAssertEqual(result.version.build,105)
        XCTAssertEqual(result.runID,2)
        XCTAssertEqual(result.downloadURL.host,"github.com")
        XCTAssertEqual(result.digest,digest)
        XCTAssertNil(try AppUpdateCheck.latestPublicBuild(JSONSerialization.data(withJSONObject:[release(104,1)])))
    }
    func testVersionOnlyIPAWithBuildInTag()throws {
        let digest="sha256:"+String(repeating:"b",count:64)
        func release(_ tag:String,_ name:String)->[String:Any] {
            ["tag_name":tag,"draft":false,"assets":[["id":1,"name":name,"state":"uploaded","digest":digest,"size":1024]]]
        }
        let data=try JSONSerialization.data(withJSONObject:[
            release("ios-build-1","GarlicTransfer-iOS-prototype-unsigned-v0.4.96-b107.ipa"),
            release("ios-build-2-b108","GarlicTransfer-iOS-0.4.97.ipa"),
            release("ios-build-3-b109","GarlicTransfer-iOS-0.4.97.ipa"),
            release("ios-build-4","GarlicTransfer-iOS-9.9.9.ipa"),
            release("ios-build-5-b110","GarlicTransfer-iOS-09.9.9.ipa"),
            release("ios-build-6-b0109","GarlicTransfer-iOS-9.9.9.ipa"),
            release("ios-build-7-b110","GarlicTransfer-iOS-9.9.9.ipa.sha256")
        ])
        let result=try XCTUnwrap(AppUpdateCheck.latestPublicBuild(data))
        XCTAssertEqual(result.version,AppBuildVersion(version:"0.4.97",build:109))
        XCTAssertEqual(result.assetName,"GarlicTransfer-iOS-0.4.97.ipa")
        XCTAssertEqual(result.tag,"ios-build-3-b109")
        XCTAssertEqual(result.downloadURL.path,"/jxz4y/GarlicTransfer-iOS/releases/download/ios-build-3-b109/GarlicTransfer-iOS-0.4.97.ipa")
    }
    func testInstalledReleaseStatus()throws {
        let digest="sha256:"+String(repeating:"a",count:64)
        func release(_ name:String,_ pre:Bool,_ run:Int)->[String:Any] {
            ["tag_name":"ios-build-\(run)-b109","name":name,"draft":false,"prerelease":pre,"assets":[["id":run,"name":"GarlicTransfer-iOS-0.4.98.ipa","state":"uploaded","digest":digest,"size":1024]]]
        }
        func parse(_ releases:[[String:Any]])throws->AvailableAppBuild {
            try XCTUnwrap(AppUpdateCheck.latestPublicBuild(JSONSerialization.data(withJSONObject:releases)))
        }
        let alpha=try parse([release("Alpha build",false,1)])
        let beta=try parse([release("Beta build",false,2)])
        let flagged=try parse([release("Development build",true,3)])
        let stable=try parse([release("Stable",false,4)])
        let old=AppBuildVersion(version:"0.4.97",build:108)
        let next=AppBuildVersion(version:"0.4.99",build:110)
        XCTAssertTrue(alpha.isPrerelease)
        XCTAssertTrue(beta.isPrerelease)
        XCTAssertTrue(flagged.isPrerelease)
        XCTAssertFalse(stable.isPrerelease)
        XCTAssertEqual(InstalledReleaseStatus.resolve(installed:old,latest:alpha),.outdated)
        XCTAssertEqual(InstalledReleaseStatus.resolve(installed:alpha.version,latest:alpha),.prerelease)
        XCTAssertEqual(InstalledReleaseStatus.resolve(installed:stable.version,latest:stable),.current)
        XCTAssertEqual(InstalledReleaseStatus.resolve(installed:next,latest:stable),.newerUnpublished)
        XCTAssertEqual(InstalledReleaseStatus.resolve(installed:old,latest:nil),.unknown)
        XCTAssertFalse(try parse([release("Stable",false,4),release("Beta",true,5)]).isPrerelease)
    }

    func testActionsMetadata()throws {
        let version=try XCTUnwrap(ActionsUpdateCheck.versionFromProject(Data("MARKETING_VERSION: 0.4.98\nCURRENT_PROJECT_VERSION: 109\n".utf8)))
        XCTAssertEqual(version.build,109)
        let digest="sha256:"+String(repeating:"a",count:64)
        let json=try JSONSerialization.data(withJSONObject:["artifacts":[
            ["id":5,"name":"GarlicTransfer-iOS-0.4.98","size_in_bytes":1024,"expired":false,"digest":digest],
            ["id":6,"name":"GarlicTransfer-iOS-0.4.98","size_in_bytes":1024,"expired":true,"digest":digest]
        ]])
        let result=try XCTUnwrap(ActionsUpdateCheck.artifactBuild(json,version:version,run:4))
        XCTAssertEqual(result.artifactID,5)
        XCTAssertFalse(result.supportsDirectSigner)
        XCTAssertTrue(result.isActionsArtifact)
        XCTAssertTrue(result.isPrerelease)
        XCTAssertEqual(result.page.path,"/jxz4y/GarlicTransfer-iOS/actions/runs/4")
        XCTAssertThrowsError(try ActionsUpdateCheck.validatedStorageURL("https://example.org/archive"))
        XCTAssertNoThrow(try ActionsUpdateCheck.validatedStorageURL("https://example.blob.core.windows.net/archive?sig=example"))
    }

    func testRawActionsIPASelection()throws {
        let version=try XCTUnwrap(AppBuildVersion(version:"0.4.100",build:118))
        let digest="sha256:"+String(repeating:"c",count:64)
        let data=try JSONSerialization.data(withJSONObject:["artifacts":[
            ["id":1,"name":"GarlicTransfer-iOS-0.4.100","size_in_bytes":2000,"expired":false,"digest":digest],
            ["id":2,"name":version.ipaFilename,"size_in_bytes":1900,"expired":false,"digest":digest],
            ["id":3,"name":version.ipaFilename,"size_in_bytes":1900,"expired":true,"digest":digest],
            ["id":4,"name":version.ipaFilename,"size_in_bytes":1900,"expired":false,"digest":"bad"],
            ["id":5,"name":"GarlicTransfer-iOS-0.4.99.ipa","size_in_bytes":1900,"expired":false,"digest":digest]
        ]])
        let result=try XCTUnwrap(ActionsUpdateCheck.artifactBuild(data,version:version,run:99))
        XCTAssertEqual(result.artifactID,1)
        XCTAssertEqual(result.rawIPAArtifactID,2)
        XCTAssertEqual(result.digest,digest)
        XCTAssertTrue(result.supportsDirectSigner)
    }
}
