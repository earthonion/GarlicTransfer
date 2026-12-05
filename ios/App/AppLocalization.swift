import Foundation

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
        "Cannot read queue: {0}",
        "Workspace export failed: {0}",
        "{0} save(s) waiting to resume.",
        "{0} save(s) queued.",
        "{0}: {1} of {2} completed",
        "{0}: processing up to {1} save(s)…",
        "GarlicSaves rate limit, waiting {0} seconds…",
        "Imported {0} save(s) for {1}. Tap Start / resume queue.",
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
    static func message(_ original: String, language: String) -> String {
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
                    result += operation ? bundle.localizedString(forKey: value.capitalized, value: value, table: nil) : value
                } else { result += String(rest[open...close]) }
                rest = rest[rest.index(after: close)...]
            }
            return result + String(rest)
        }
        return original
    }
}
