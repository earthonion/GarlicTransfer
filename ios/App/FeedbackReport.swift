import Foundation
import UIKit
import Darwin

@MainActor enum FeedbackReport {
    // Hardware identifiers are model codes, not device-specific IDs.
    // Reference: https://iosref.com/hardware-strings
    private static func modelName(_ identifier: String) -> String? {
        switch identifier {
        case "iPhone11,2": return "iPhone XS"
        case "iPhone11,4", "iPhone11,6": return "iPhone XS Max"
        case "iPhone11,8": return "iPhone XR"
        case "iPhone12,1": return "iPhone 11"
        case "iPhone12,3": return "iPhone 11 Pro"
        case "iPhone12,5": return "iPhone 11 Pro Max"
        case "iPhone12,8": return "iPhone SE (2nd generation)"
        case "iPhone13,1": return "iPhone 12 mini"
        case "iPhone13,2": return "iPhone 12"
        case "iPhone13,3": return "iPhone 12 Pro"
        case "iPhone13,4": return "iPhone 12 Pro Max"
        case "iPhone14,2": return "iPhone 13 Pro"
        case "iPhone14,3": return "iPhone 13 Pro Max"
        case "iPhone14,4": return "iPhone 13 mini"
        case "iPhone14,5": return "iPhone 13"
        case "iPhone14,6": return "iPhone SE (3rd generation)"
        case "iPhone14,7": return "iPhone 14"
        case "iPhone14,8": return "iPhone 14 Plus"
        case "iPhone15,2": return "iPhone 14 Pro"
        case "iPhone15,3": return "iPhone 14 Pro Max"
        case "iPhone15,4": return "iPhone 15"
        case "iPhone15,5": return "iPhone 15 Plus"
        case "iPhone16,1": return "iPhone 15 Pro"
        case "iPhone16,2": return "iPhone 15 Pro Max"
        case "iPhone17,1": return "iPhone 16 Pro"
        case "iPhone17,2": return "iPhone 16 Pro Max"
        case "iPhone17,3": return "iPhone 16"
        case "iPhone17,4": return "iPhone 16 Plus"
        case "iPhone17,5": return "iPhone 16e"
        case "iPhone18,1": return "iPhone 17 Pro"
        case "iPhone18,2": return "iPhone 17 Pro Max"
        case "iPhone18,3": return "iPhone 17"
        case "iPhone18,4": return "iPhone Air"
        case "iPhone18,5": return "iPhone 17e"
        case "iPhone19,2": return "iPhone 18 Pro"
        case "iPhone19,3", "iPhone19,7": return "iPhone 18 Pro Max"
        case "iPhone19,4": return "iPhone Duo"
        case "iPad7,5", "iPad7,6": return "iPad (6th generation)"
        case "iPad7,11", "iPad7,12": return "iPad (7th generation)"
        case "iPad11,6", "iPad11,7": return "iPad (8th generation)"
        case "iPad12,1", "iPad12,2": return "iPad (9th generation)"
        case "iPad13,18", "iPad13,19": return "iPad (10th generation)"
        case "iPad15,7", "iPad15,8": return "iPad (A16)"
        case "iPad11,1", "iPad11,2": return "iPad mini (5th generation)"
        case "iPad14,1", "iPad14,2": return "iPad mini (6th generation)"
        case "iPad16,1", "iPad16,2": return "iPad mini (A17 Pro)"
        case "iPad19,1", "iPad19,2": return "iPad mini (A20 Pro)"
        case "iPad11,3", "iPad11,4": return "iPad Air (3rd generation)"
        case "iPad13,1", "iPad13,2": return "iPad Air (4th generation)"
        case "iPad13,16", "iPad13,17": return "iPad Air (5th generation)"
        case "iPad14,8", "iPad14,9": return "iPad Air 11-inch (M2)"
        case "iPad14,10", "iPad14,11": return "iPad Air 13-inch (M2)"
        case "iPad15,3", "iPad15,4": return "iPad Air 11-inch (M3)"
        case "iPad15,5", "iPad15,6": return "iPad Air 13-inch (M3)"
        case "iPad16,8", "iPad16,9": return "iPad Air 11-inch (M4)"
        case "iPad16,10", "iPad16,11": return "iPad Air 13-inch (M4)"
        case "iPad7,3", "iPad7,4": return "iPad Pro 10.5-inch"
        case "iPad7,1", "iPad7,2": return "iPad Pro 12.9-inch (2nd generation)"
        case "iPad8,1", "iPad8,2", "iPad8,3", "iPad8,4": return "iPad Pro 11-inch (1st generation)"
        case "iPad8,5", "iPad8,6", "iPad8,7", "iPad8,8": return "iPad Pro 12.9-inch (3rd generation)"
        case "iPad8,9", "iPad8,10": return "iPad Pro 11-inch (2nd generation)"
        case "iPad8,11", "iPad8,12": return "iPad Pro 12.9-inch (4th generation)"
        case "iPad13,4", "iPad13,5", "iPad13,6", "iPad13,7": return "iPad Pro 11-inch (3rd generation)"
        case "iPad13,8", "iPad13,9", "iPad13,10", "iPad13,11": return "iPad Pro 12.9-inch (5th generation)"
        case "iPad14,3", "iPad14,4": return "iPad Pro 11-inch (4th generation)"
        case "iPad14,5", "iPad14,6": return "iPad Pro 12.9-inch (6th generation)"
        case "iPad16,3", "iPad16,4": return "iPad Pro 11-inch (M4)"
        case "iPad16,5", "iPad16,6": return "iPad Pro 13-inch (M4)"
        case "iPad17,1", "iPad17,2": return "iPad Pro 11-inch (M5)"
        case "iPad17,3", "iPad17,4": return "iPad Pro 13-inch (M5)"
        default: return nil
        }
    }

    static var hardwareModel: String {
        #if targetEnvironment(simulator)
        let identifier = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? ""
        let name = modelName(identifier) ?? (identifier.isEmpty ? UIDevice.current.model : identifier)
        return "Simulator (\(name))"
        #else
        var info = utsname()
        guard uname(&info) == 0 else { return UIDevice.current.model }
        let identifier = withUnsafeBytes(of: &info.machine) { bytes in
            String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
        }
        return modelName(identifier) ?? (identifier.isEmpty ? UIDevice.current.model : "\(UIDevice.current.model) (\(identifier))")
        #endif
    }

    static func workerIssueURL()->URL? {
        URL(string:"https://github.com/earthonion/garlic-worker/issues/new")
    }

    static func bugMetadata(backend:String,transferBackend:String,proxyEnabled:Bool)->String {
        let version=Bundle.main.object(forInfoDictionaryKey:"CFBundleShortVersionString") as? String ?? "Unknown"
        let build=Bundle.main.object(forInfoDictionaryKey:"CFBundleVersion") as? String ?? "Unknown"
        return """
        ### Device Information
        - Device: \(hardwareModel)
        - OS Version: \(UIDevice.current.systemVersion)
        - App Version: \(version)
        - Build: \(build)

        ### App Configuration
        - Oracle Backend: \(backend)
        - Transfer Oracle: \(transferBackend)
        - Network Proxy Enabled: \(proxyEnabled ? "Yes" : "No")
        """
    }

    static func issueURL(bug: Bool, backend: String, proxyEnabled: Bool) -> URL? {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "Unknown"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "Unknown"
        let body: String
        if bug {
            body = """
            ### Device Information
            - Device: \(hardwareModel)
            - OS Version: \(UIDevice.current.systemVersion)
            - App Version: \(version)
            - Build: \(build)

            ### App Configuration
            - Oracle Backend: \(backend)
            - Network Proxy Enabled: \(proxyEnabled ? "Yes" : "No")

            ### Issue Description
            <!-- Describe your issue here -->

            ### Additional Information
            <!-- Optional screenshots or redacted logs. Do not include account IDs, IP addresses, keys or save files. -->
            """
        } else {
            body = """
            ### Feedback or Feature Request
            <!-- Describe your suggestion or feedback -->

            ### Why would this be useful?

            ### Additional Information
            <!-- Do not include private account or save data. -->
            """
        }
        var components = URLComponents()
        components.scheme = "https"
        components.host = "github.com"
        components.path = "/earthonion/GarlicTransfer/issues/new"
        components.queryItems = [
            URLQueryItem(name: "template", value: bug ? "bug_report.md" : "feedback.md"),
            URLQueryItem(name: "title", value: bug ? "[Bug] " : "[Feedback] "),
            URLQueryItem(name: "body", value: body)
        ]
        return components.url
    }
}
