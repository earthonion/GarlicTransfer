import Foundation
import XCTest
@testable import GarlicCore

final class PublishedSaveTests: XCTestCase {
    private func temporaryFolder() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        return root
    }

    func testDuplicateManifestIDsCannotSelectAnArbitraryOriginal() {
        struct Record: Identifiable { let id: Int }
        let entries = [1,2,3,2,4,3,2].map { Record(id: $0) }
        XCTAssertEqual(PublishedSave.unambiguous(entries).map(\.id), [1,4])
    }

    func testChangedCopyAtSamePathIsPreserved() throws {
        let root = try temporaryFolder()
        let original = root.appendingPathComponent("original")
        let copy = root.appendingPathComponent("copy")
        try Data([1,2]).write(to: original)
        try FileManager.default.copyItem(at: original, to: copy)
        XCTAssertNoThrow(try PublishedSave.verifyDownload(copy, original: original))
        try Data([2,1]).write(to: copy, options: .atomic)
        XCTAssertThrowsError(try PublishedSave.verifyDownload(copy, original: original))
        XCTAssertEqual(try Data(contentsOf: copy), Data([2,1]))
        XCTAssertEqual(try Data(contentsOf: original), Data([1,2]))
    }

    func testRejectsLinkedCategoryAndNestedGroup() throws {
        let root = try temporaryFolder()
        let other = try temporaryFolder()
        let group = try PublishedSave.directory(in: root, parts: ["Downloads","Game"], create: true)
        XCTAssertNoThrow(try PublishedSave.directory(in: root, parts: ["Downloads","Game"], create: false))
        for parent in [root, group] {
            try FileManager.default.createSymbolicLink(at: parent.appendingPathComponent("link"), withDestinationURL: other)
        }
        for path in [["link"], ["Downloads","Game","link","batch"], [".."], ["a/b"]] {
            for create in [true,false] {
                XCTAssertThrowsError(try PublishedSave.directory(in: root, parts: path, create: create))
            }
        }
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: other.path).isEmpty)
    }
}
