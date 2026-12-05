import Foundation
import XCTest
@testable import GarlicCore

final class WorkspaceTests:XCTestCase {
    func testDetectIndependentRootsAndRejectLinks()throws {
        let fm=FileManager.default
        let root=fm.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
        defer{try? fm.removeItem(at:root)}
        for name in ["slot1","slot2"] {
            let slot=root.appendingPathComponent(name,isDirectory:true)
            let sys=slot.appendingPathComponent("sce_sys",isDirectory:true)
            try fm.createDirectory(at:sys,withIntermediateDirectories:true)
            try Data([1]).write(to:sys.appendingPathComponent("param.sfo"))
            try Data([2]).write(to:sys.appendingPathComponent("keystone"))
            try Data("{}".utf8).write(to:slot.appendingPathComponent("chives.json"))
            try Data(name.utf8).write(to:slot.appendingPathComponent("save.dat"))
        }
        XCTAssertEqual(try SaveWorkspace.roots(root).map{$0.lastPathComponent},["slot1","slot2"])
        XCTAssertThrowsError(try SaveWorkspace.archive(root))
        let archive=try SaveWorkspace.archive(root,limit:65536,single:false)
        var output:[String:Data]=[:]
        try SaveOwner.visitArchiveFiles(archive){output[$0]=$1}
        XCTAssertEqual(output["slot2/save.dat"],Data("slot2".utf8))
        try fm.createSymbolicLink(at:root.appendingPathComponent("link"),withDestinationURL:root.appendingPathComponent("slot1"))
        XCTAssertThrowsError(try SaveWorkspace.roots(root))
    }
}

extension WorkspaceTests {
    func testExportUsesCurrentEditedFiles()throws {
        let fm=FileManager.default
        let root=fm.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
        defer{try? fm.removeItem(at:root)}
        let sys=root.appendingPathComponent("sce_sys",isDirectory:true)
        try fm.createDirectory(at:sys,withIntermediateDirectories:true)
        try Data([1]).write(to:sys.appendingPathComponent("param.sfo"))
        try Data([2]).write(to:sys.appendingPathComponent("keystone"))
        try Data("{}".utf8).write(to:root.appendingPathComponent("chives.json"))
        let existing=root.appendingPathComponent("save.dat")
        let removed=root.appendingPathComponent("remove.dat")
        try Data([1]).write(to:existing)
        try Data([2]).write(to:removed)
        _=try SaveWorkspace.archive(root,limit:65536,single:false)
        try Data([3,4]).write(to:existing)
        try fm.removeItem(at:removed)
        try Data([5]).write(to:root.appendingPathComponent("new.dat"))
        var files:[String:Data]=[:]
        try SaveOwner.visitArchiveFiles(SaveWorkspace.archive(root,limit:65536,single:false)){files[$0]=$1}
        XCTAssertEqual(files["save.dat"],Data([3,4]))
        XCTAssertEqual(files["new.dat"],Data([5]))
        XCTAssertNil(files["remove.dat"])
    }
}
