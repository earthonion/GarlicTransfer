import Foundation

/// Shared checks for Files copies. The container itself comes from FileManager.
public enum PublishedSave {
    public static func unambiguous<Entry: Identifiable>(_ entries: [Entry]) -> [Entry] {
        var seen = Set<Entry.ID>()
        var duplicates = Set<Entry.ID>()
        for entry in entries where !seen.insert(entry.id).inserted {
            duplicates.insert(entry.id)
        }
        return entries.filter { !duplicates.contains($0.id) }
    }

    public static func directory(in root: URL, parts: [String], create: Bool) throws -> URL {
        var current = root
        let fm = FileManager.default
        for part in parts {
            guard !part.isEmpty, part != ".", part != "..",
                  !part.contains("/"), !part.contains("\\"), !part.contains("\0") else {
                throw WorkerError.invalid("Invalid public save location")
            }
            current = current.appendingPathComponent(part, isDirectory: true)
            if create && !fm.fileExists(atPath: current.path) {
                #if os(iOS)
                try fm.createDirectory(at: current, withIntermediateDirectories: false,
                                       attributes: [.protectionKey: FileProtectionType.complete])
                #else
                try fm.createDirectory(at: current, withIntermediateDirectories: false)
                #endif
            }
            let values = try current.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard values.isDirectory == true, values.isSymbolicLink != true else {
                throw WorkerError.invalid("The public save group is not a regular directory")
            }
        }
        return current
    }

    /// A publication receipt records a location. Its contents can change in Files.
    public static func verifyDownload(_ copy: URL, original: URL) throws {
        for url in [copy, original] {
            let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard values.isRegularFile == true, values.isSymbolicLink != true else {
                throw WorkerError.invalid("Publication source is not a regular file")
            }
        }
        guard FileManager.default.contentsEqual(atPath: copy.path, andPath: original.path) else {
            throw WorkerError.invalid("The public download has changed. Move its copy in Files first.")
        }
    }
}
