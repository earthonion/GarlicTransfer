import SwiftUI
import UIKit
import Foundation
import GarlicCore

enum AppearanceMode:String,CaseIterable {
    case system="Default",light="Light",dark="Dark"
    var preferredScheme:ColorScheme? {
        switch self {
        case .system:return nil
        case .light:return .light
        case .dark:return .dark
        }
    }
}
enum MobileTheme:String,CaseIterable {
    case classic="Garlic Classic",spicy="Spicy Garlic",chill="Chill Onion",evil="Evil Onion",green="Green Onion",onion="Onion",neon="Neon Green"
    var scheme:ColorScheme { self == .onion ? .light : .dark }
    private var palette:(UInt32,UInt32,UInt32) {
        switch self {
        case .classic:return (0x0b0f14,0x161d27,0x4a90d9)
        case .spicy:return (0x0a1117,0x16242e,0xad5260)
        case .chill:return (0x101316,0x1b2328,0x64d2e0)
        case .evil:return (0x17101e,0x281b34,0xc28aff)
        case .green:return (0x101811,0x18291d,0x8ade72)
        case .onion:return (0xfafafa,0xf0f3f7,0x246ca8)
        case .neon:return (0x000000,0x101410,0x39ff14)
        }
    }
    private func color(_ hex:UInt32)->Color {Color(red:Double((hex>>16)&255)/255,green:Double((hex>>8)&255)/255,blue:Double(hex&255)/255)}
    var background:Color {color(palette.0)}
    var surface:Color {color(palette.1)}
    var accent:Color {color(palette.2)}
    // Keep the original palette in its native appearance, but use
    // contrast-appropriate surfaces when the user overrides light/dark.
    func background(for scheme:ColorScheme)->Color {
        if scheme==self.scheme {return background}
        return scheme == .light ? Color(uiColor:.systemGroupedBackground) : color(0x0b0f14)
    }
    func surface(for scheme:ColorScheme)->Color {
        if scheme==self.scheme {return surface}
        return scheme == .light ? Color(uiColor:.secondarySystemGroupedBackground) : color(0x161d27)
    }
}
struct ReportLine: Codable, Identifiable {
    var id=UUID()
    let date:Date
    let category:String
    let message:String
    var text:String {"\(date.ISO8601Format()) [\(category)] \(message)"}
    func localizedText(language:String)->String {
        let category=AppLocalization.message(self.category,language:language)
        let message=AppLocalization.message(self.message,language:language)
        return "\(date.ISO8601Format()) [\(category)] \(message)"
    }
    static func redact(_ input:String)->String {
        var value=String(input.prefix(1000))
        for pattern in [
            #"(?i)\b(?:[a-f0-9]{16,}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\b"#,
            #"\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b"#,
            #"(?i)(?:worker[_ -]?key|job[_ -]?token|authorization|bearer)\s*[:=]\s*\S+"#,
            #"(?i)(?:/private/var/|/var/mobile/)[^\s]+"#
        ] {value=value.replacingOccurrences(of:pattern,with:"[redacted]",options:.regularExpression)}
        return value
    }
}
@MainActor struct ReportLogView:View {
    @AppStorage("privacyMode") private var privacyMode=false
    @ObservedObject var model:Model
    var uploadsOnly=false
    @State private var confirmClear=false
    private var entries:[ReportLine] {uploadsOnly ? model.uploadHistory : model.logs}
    var body:some View {
        ScrollViewReader {proxy in
            ScrollView {
                LazyVStack(alignment:.leading,spacing:8) {
                    if entries.isEmpty {Text(model.localized(uploadsOnly ? "No cached upload logs." : "No log entries yet."))}
                    if privacyMode {Text("Activity log hidden in Privacy Mode.")}
                    else {ForEach(entries) {line in
                        Text(line.localizedText(language:model.uiLanguage)).font(.system(.caption,design:.monospaced)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
                    }}
                    Color.clear.frame(height:1).id("end")
                }.padding()
            }.onAppear{proxy.scrollTo("end",anchor:.bottom)}
            .onChange(of:entries.last?.id){_,_ in proxy.scrollTo("end",anchor:.bottom)}
        }
        .navigationTitle(model.localized(uploadsOnly ? "Upload History" : "Activity log"))
        .toolbar {
            ToolbarItemGroup(placement:.topBarTrailing) {
                ShareLink(item:privacyMode ? model.localized("Activity log hidden in Privacy Mode.") : (uploadsOnly ? model.uploadHistoryReport : model.reportText)) {Image(systemName:"square.and.arrow.up")}
                Button("Clear"){confirmClear=true}.disabled(uploadsOnly && !model.canClearCache)
            }
        }
        .safeAreaInset(edge:.bottom) {
            Text("Review logs before sharing. Keys and common identifiers are redacted, error messages may contain other personal details.").font(.caption).padding().frame(maxWidth:.infinity).background(.regularMaterial)
        }
        .confirmationDialog("Clear diagnostic history?",isPresented:$confirmClear) {
            Button("Clear log",role:.destructive){if uploadsOnly {model.clearUploadHistory()} else {model.clearLogs()}}
        }
    }
}
@MainActor struct ExperimentalView:View {
    @AppStorage("privacyMode") private var privacyMode=false
    @ObservedObject var model:Model
    @State private var confirmCache=false
    @State private var confirmMetadataReset=false
    var body:some View {
        List {
            Section("Processing speed") {
                Picker("Mode",selection:Binding(get:{model.processingMode},set:{model.setProcessingMode($0)})) {
                    ForEach(QueueProcessingMode.allCases,id:\.self){mode in Text(LocalizedStringKey(mode.rawValue)).tag(mode)}
                }.pickerStyle(.segmented).disabled(model.busy)
                if model.manualProcessingMode != nil {
                    Button("Use account default"){model.resetProcessingMode()}.disabled(model.busy)
                }
                Text(model.localized("Account default")+": "+model.localized(model.accountDefaultProcessingMode.rawValue)+(model.hasVerifiedPriority ? " · "+model.localized("Priority account") : "")).font(.caption).foregroundStyle(.secondary)
                Text(model.localized(model.useLocalWorker ? "Local JB processing always runs one job at a time." : (model.processingMode == .fast ? "Rolling queue, up to two jobs with automatic server-error fallback." : "One job at a time."))).font(.caption).foregroundStyle(.secondary)
            }
            Section("Cache") {
                Button(role:.destructive){confirmCache=true} label:{Label("Clear Cache",systemImage:"trash")}
                    .disabled(!model.canClearCache)
                Text("Removes temporary transfer data and cached upload logs. Keeps saves, accounts, pairing and PS5 metadata, so no new browse is required.").font(.caption).foregroundStyle(.secondary)
                Button(role:.destructive){confirmMetadataReset=true} label:{Label("Reset PS5 Metadata",systemImage:"arrow.clockwise")}
                    .disabled(!model.canResetPS5Metadata)
                Text("For upload troubleshooting only. Removes the saved catalogue for the current or last selected PS5. Browse its save list once to restore it.").font(.caption).foregroundStyle(.secondary)
                if !model.cacheStatus.isEmpty {Text(model.localized(privacyMode ? "Hidden in Privacy mode" : model.cacheStatus)).font(.caption).foregroundStyle(.secondary)}
            }
            Section("Diagnostics") {
                NavigationLink("Upload History"){ReportLogView(model:model,uploadsOnly:true)}
                NavigationLink("Activity log"){ReportLogView(model:model)}
            }
        }.navigationTitle("Experimental")
        .confirmationDialog("Clear local cache?",isPresented:$confirmCache,titleVisibility:.visible) {
            Button("Clear Cache",role:.destructive){model.clearLocalCache()}
            Button("Cancel",role:.cancel){}
        } message: {
            Text("Temporary transfer data and cached upload logs are removed. Your saves, accounts, pairing, PS5 metadata and job history will be kept.")
        }
        .confirmationDialog("Reset PS5 metadata?",isPresented:$confirmMetadataReset,titleVisibility:.visible) {
            Button("Reset PS5 Metadata",role:.destructive){model.resetPS5Metadata()}
            Button("Cancel",role:.cancel){}
        } message: {
            Text("Your saves and pairing will be kept. You will need to browse the PS5 save list once before uploading again.")
        }
    }
}
