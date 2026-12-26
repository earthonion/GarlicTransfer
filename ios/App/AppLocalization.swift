import Foundation
import UIKit

// Choose wording from the device family, not its screen size or orientation.
enum DeviceCopy {
    @MainActor static var name: String {
        switch UIDevice.current.userInterfaceIdiom {
        case .pad: return "iPad"
        case .phone: return "iPhone"
        default: return "device"
        }
    }
    static func text(_ value: String, device: String) -> String {
        guard device == "iPhone" || device == "iPad" else { return value }
        return value
            .replacingOccurrences(of: "this device", with: "your " + device)
            .replacingOccurrences(of: "your system setting", with: "your " + device + "'s system setting")
            .replacingOccurrences(of: "Files → GarlicTransfer", with: "Files → On My " + device + " → GarlicTransfer")
    }
    @MainActor static func text(_ value: String) -> String {
        text(value, device: name)
    }
}

// Translate at display time. Persisted diagnostic text and protocol values remain unchanged.
enum AppLocalization {
    static let languages = ["auto", "en", "es", "fr", "pt-BR", "zh-Hans"]
    private static let bundles: [String: Bundle] = Dictionary(uniqueKeysWithValues: languages.compactMap { code in
        guard let path = Bundle.main.path(forResource: code, ofType: "lproj"), let bundle = Bundle(path: path) else { return nil }
        return (code, bundle)
    })
    private static func bundle(_ language: String) -> Bundle? {
        let code = language == "auto" ? Bundle.preferredLocalizations(from: languages.filter { $0 != "auto" }, forPreferences: Locale.preferredLanguages).first ?? "en" : language
        return bundles[code]
    }
    private static let templates: [(String, NSRegularExpression)] = [
        "Import failed: {0}",
        "Delete failed: {0}",
        "Recovery failed: {0}",
        "Queue removal failed: {0}",
        "Queued {0} downloaded saves for decryption.",
        "Failed adding {0} saves",
        "Remove {0} save(s) from this device's queue? Original files and completed results are kept.",
        "Remove {0} save(s) from your iPhone's queue? Original files and completed results are kept.",
        "Remove {0} save(s) from your iPad's queue? Original files and completed results are kept.",
        "Remove {0} downloaded original(s) and {1} result(s) or queue entries from GarlicTransfer.",
        "Includes {0} additional linked result(s) or jobs.",
        "Cannot read queue: {0}",
        "Workspace export failed: {0}",
        "{0} save(s) waiting to resume.",
        "{0} save(s) queued.",
        "{0}: {1} of {2} completed",
        "{0}: processing up to {1} save(s)…",
        "{0}: up to {1} concurrent server jobs…",
        "Queued {0} of {1}",
        "Uploading chunks {0} of {1}…",
        "Submitting batch of {0} saves…",
        "GarlicSaves rate limit, waiting {0} seconds…",
        "GarlicSaves limit reached. Your saves are kept. Try again in {0} min.",
        "Imported {0} save(s) for {1}. Tap Start / resume queue.",
        "Imported {0} encrypted saves.",
        "Downloaded {0} game entries. Select more saves or finish the session.",
        "Downloading {0}: {1} · {2} · {3}",
        "{0} batch completed, {1} results. Results copied to Files where supported.",
        "TCP {0} connected. Waiting for console handshake…",
        "[Command] ERROR: {0}",
        "[Data] ERROR: {0}",
        "Account {0}",
        "Firmware {0}",
        "Worker test failed: {0}",
        "Compatible helper detected ({0}).",
        "{0} · Paired",
        "{0} · Discovered, not paired",
        "{0} consoles found. Select your PS5."
    ].compactMap { template in
        var pattern = NSRegularExpression.escapedPattern(for: template)
        for index in 0..<4 {
            pattern = pattern.replacingOccurrences(of: NSRegularExpression.escapedPattern(for: "{\(index)}"), with: "(.+?)")
        }
        guard let regex = try? NSRegularExpression(pattern: "^" + pattern + "$") else { return nil }
        return (template, regex)
    }
    /// Remove prose separators only. Keep URL schemes, ports, timestamps and
    /// other punctuation inside technical values intact.
    static func displayCopy(_ original: String) -> String {
        var value = original.replacingOccurrences(of: #"[ \t\u00A0\u202F]*:[ \t\u00A0\u202F]+"#, with: " · ", options: .regularExpression)
        value = value.replacingOccurrences(of: "：", with: " ")
        value = value.replacingOccurrences(of: "；", with: "。")
        if let regex = try? NSRegularExpression(pattern: #"[ \t\u00A0\u202F]*;[ \t\u00A0\u202F]+(\p{L})"#) {
            let matches = regex.matches(in: value, range: NSRange(value.startIndex..<value.endIndex, in: value))
            for match in matches.reversed() {
                let ns = value as NSString
                let letter = ns.substring(with: match.range(at: 1))
                value = ns.replacingCharacters(in: match.range, with: ". " + letter.uppercased())
            }
        }
        return value.replacingOccurrences(of: #"[ \t]*;$"#, with: ".", options: .regularExpression)
    }
    static func message(_ original: String, language: String) -> String {
        displayCopy(translatedMessage(original, language: language))
    }
    // Only these fixed failure reasons are translated inside a status.
    // Filenames, user input and arbitrary service responses remain literal.
    private static let localFailures: Set<String> = [
        "The public download has changed. Move its copy in Files first.",
        "Choose a nonempty file or ZIP up to 1 GiB.",
        "Duplicate queue entry identifiers.",
        "Accepted job receipt found without its queue."
    ]
    static func translatedMessage(_ original: String, language: String) -> String {
        guard let bundle = bundle(language) else { return original }
        let exact = bundle.localizedString(forKey: original, value: original, table: nil)
        if exact != original { return exact }
        let range = NSRange(original.startIndex..<original.endIndex, in: original)
        for (key, regex) in templates {
            guard let match = regex.firstMatch(in: original, range: range) else { continue }
            let translated = bundle.localizedString(forKey: key, value: key, table: nil)
            if translated == key { return original }
            // Replace placeholders in a single pass so captured user data is never interpreted as a template.
            var result = ""
            var rest = translated[...]
            while let open = rest.firstIndex(of: "{"), let close = rest[open...].firstIndex(of: "}") {
                result += String(rest[..<open])
                let token = rest[rest.index(after: open)..<close]
                if let index = Int(token), index + 1 < match.numberOfRanges,
                   let capture = Range(match.range(at: index + 1), in: original) {
                    let value = String(original[capture])
                    let operation = !key.hasPrefix("{0} · ") && ["decrypt", "encrypt", "resign"].contains(value.lowercased())
                    if operation {
                        result += bundle.localizedString(forKey: value.capitalized, value: value, table: nil)
                    } else if (key == "Import failed: {0}" || key == "Delete failed: {0}" || key == "Cannot read queue: {0}"), localFailures.contains(value) {
                        result += bundle.localizedString(forKey: value, value: value, table: nil)
                    } else {
                        result += value
                    }
                } else { result += String(rest[open...close]) }
                rest = rest[rest.index(after: close)...]
            }
            return result + String(rest)
        }
        return original
    }
}
