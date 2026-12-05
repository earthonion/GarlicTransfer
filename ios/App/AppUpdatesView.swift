import SwiftUI
import Security
import GarlicCore

enum AppBuild {
    static var installed:AppBuildVersion? {
        let info=Bundle.main.infoDictionary ?? [:]
        let version=(info["GarlicBuildVersion"] as? String) ?? (info["CFBundleShortVersionString"] as? String) ?? ""
        let number=(info["GarlicBuildNumber"] as? String) ?? (info["CFBundleVersion"] as? String) ?? ""
        guard let build=Int(number) else{return nil}
        return AppBuildVersion(version:version,build:build)
    }
    static var display:String {
        if let installed {return "\(installed.version) (\(installed.build))"}
        return "Unknown version"
    }
}
private enum UpdateTokenStore {
    static func query(publishing:Bool)->[String:Any] {
        [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"GarlicTransfer.iOS",kSecAttrAccount as String:publishing ? "github-publish-token" : "github-update-token"]
    }
    static func load()->String? {
        var q=query(publishing:false);q[kSecReturnData as String]=true;q[kSecMatchLimit as String]=kSecMatchLimitOne
        var value:CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary,&value)==errSecSuccess,let data=value as? Data else{return nil}
        return String(data:data,encoding:.utf8)
    }
    static func save(_ token:String)throws {
        let query=query(publishing:false)
        var entry=query
        let value=Data(token.utf8)
        let rc=SecItemUpdate(query as CFDictionary,[kSecValueData as String:value,kSecAttrAccessible as String:kSecAttrAccessibleWhenUnlockedThisDeviceOnly] as CFDictionary)
        if rc==errSecItemNotFound {
            entry[kSecValueData as String]=value
            entry[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            guard SecItemAdd(entry as CFDictionary,nil)==errSecSuccess else{throw WorkerError.invalid("Cannot save GitHub token.")}
        } else if rc != errSecSuccess {throw WorkerError.invalid("Cannot save GitHub token.")}
    }
    static func remove(publishing:Bool=false)throws {
        let rc=SecItemDelete(query(publishing:publishing) as CFDictionary)
        guard rc==errSecSuccess || rc==errSecItemNotFound else{throw WorkerError.invalid("Cannot remove GitHub token from Keychain")}
    }
}
@MainActor final class UpdateMonitor:ObservableObject {
    @Published private(set) var hasLegacyToken=UpdateTokenStore.load() != nil
    @Published private(set) var developerUpdatesEnabled=UserDefaults.standard.bool(forKey:"developerUpdatesEnabled")
    @Published private(set) var useActions=UserDefaults.standard.bool(forKey:"developerUpdatesEnabled") && UserDefaults.standard.bool(forKey:"updateUseActions") && UpdateTokenStore.load() != nil
    func unlockDeveloperUpdates() {
        developerUpdatesEnabled=true
        UserDefaults.standard.set(true,forKey:"developerUpdatesEnabled")
        refreshPublishingAccess()
    }
    func hideDeveloperUpdates() {
        guard !busy else{return}
        developerUpdatesEnabled=false
        resetPublishingAccess()
        UserDefaults.standard.set(false,forKey:"developerUpdatesEnabled")
        if useActions {setActions(false)}
    }
    @Published private(set) var tokenMessage=""
    @Published private(set) var canPublish=false
    @Published private(set) var publishing=false
    @Published private(set) var publishMessage=""
    private var permissionTask:Task<Void,Never>?
    private var permissionGeneration=0
    var busy:Bool {checking || downloading || openingDirectSigner || publishing}
    private func resetPublishingAccess() {
        permissionGeneration+=1
        permissionTask?.cancel();permissionTask=nil
        canPublish=false
    }
    func refreshPublishingAccess() {
        guard !publishing else{return}
        resetPublishingAccess()
        guard developerUpdatesEnabled,let token=UpdateTokenStore.load(),!token.isEmpty else{return}
        let generation=permissionGeneration
        permissionTask=Task { [weak self] in
            let allowed=(try? await ActionsUpdateCheck.canPublish(token:token)) ?? false
            guard let self,!Task.isCancelled,self.permissionGeneration==generation,
                  self.developerUpdatesEnabled,UpdateTokenStore.load()==token else{return}
            self.canPublish=allowed
            self.permissionTask=nil
        }
    }
    func publish(_ type:PublicReleaseType) {
        guard !busy,developerUpdatesEnabled,canPublish else{return}
        guard let token=UpdateTokenStore.load(),!token.isEmpty else{resetPublishingAccess();return}
        publishing=true;publishMessage="Requesting public release build…"
        Task { [weak self] in
            guard let self else{return}
            defer{self.publishing=false}
            do {
                try await ActionsUpdateCheck.dispatchPublicRelease(type,token:token)
                self.publishMessage="Release build requested. Check GitHub Actions for progress. Publication requires a successful build and tests."
            } catch {
                self.publishMessage=error is WorkerError ? error.localizedDescription : "Could not confirm the release request. Check GitHub Actions before retrying."
                self.resetPublishingAccess()
                self.tokenMessage=self.publishMessage
            }
        }
    }
    func setActions(_ enabled:Bool) {
        guard !busy else{return}
        useActions=enabled && hasLegacyToken && developerUpdatesEnabled
        UserDefaults.standard.set(useActions,forKey:"updateUseActions")
        check()
    }
    func saveToken(_ input:String)->Bool {
        guard !busy,developerUpdatesEnabled else{return false}
        let value=input.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !value.isEmpty,value.utf8.count<=512,value.utf8.allSatisfy({(33...126).contains($0)}) else{tokenMessage="Enter a valid GitHub token.";return false}
        do {
            try UpdateTokenStore.save(value)
            hasLegacyToken=true;tokenMessage="GitHub token saved."
            try? UpdateTokenStore.remove(publishing:true)
            publishMessage=""
            refreshPublishingAccess()
            setActions(true)
            return true
        } catch {tokenMessage="Could not save GitHub token.";return false}
    }
    @Published private(set) var checking=false
    @Published private(set) var latest:AvailableAppBuild?
    @Published private(set) var message=""
    @Published private(set) var lastChecked:Date?
    @Published private(set) var downloading=false
    @Published private(set) var downloadProgress:Double?
    @Published private(set) var downloadedIPA:URL?
    private var downloadedRunID:Int64?
    private var downloadedArtifactID:Int64?
    @Published private(set) var downloadMessage=""
    @Published private(set) var openingDirectSigner=false
    @Published private(set) var signerMessage=""
    private var downloadTask:Task<Void,Never>?
    private var startupAttempted=false
    private var task:Task<Void,Never>?
    var updateAvailable:Bool {
        guard let latest,let installed=AppBuild.installed else{return false}
        return installed<latest.version
    }
    func checkOnStartup() {
        guard !startupAttempted else{return}
        startupAttempted=true
        // Retire the old separate credential; never replace the selected update token.
        try? UpdateTokenStore.remove(publishing:true)
        check()
    }
    func removeLegacyToken() {
        guard !busy else{return}
        do {
            try UpdateTokenStore.remove()
            hasLegacyToken=false
            resetPublishingAccess()
            try? UpdateTokenStore.remove(publishing:true)
            publishMessage=""
            tokenMessage="GitHub token removed."
            setActions(false)
        } catch {message=error.localizedDescription}
    }
    func localIPA(for build:AvailableAppBuild)->URL? {
        guard downloadedRunID==build.runID,downloadedArtifactID==build.artifactID,
              let file=downloadedIPA,FileManager.default.isReadableFile(atPath:file.path) else{return nil}
        return file
    }
    func openSigningApp(_ build:AvailableAppBuild,open:@escaping @MainActor (URL)->Void) {
        guard !busy else{return}
        if let file=localIPA(for:build) {open(file)}
        else {download(build,onReady:open)}
    }
    func download(_ build:AvailableAppBuild,onReady:(@MainActor (URL)->Void)?=nil) {
        guard !busy else{return}
        downloading=true;downloadProgress=nil;downloadedIPA=nil
        downloadedRunID=nil;downloadedArtifactID=nil
        downloadMessage="Connecting to GitHub…"
        downloadTask=Task { [weak self] in
            guard let self else{return}
            defer{self.downloading=false;self.downloadTask=nil}
            do {
                let file=try await UpdateIPADownload.fetch(build:build,token:build.isActionsArtifact ? UpdateTokenStore.load() : nil,progress:{[weak self] fraction in
                    await MainActor.run {
                        guard let self,self.downloading else{return}
                        self.downloadProgress=fraction
                        self.downloadMessage=fraction==1 ? "Verifying IPA…" : "Downloading IPA…"
                    }
                })
                self.downloadedIPA=file
                self.downloadedRunID=build.runID;self.downloadedArtifactID=build.artifactID
                self.downloadMessage="IPA saved to Files → On My iPhone → GarlicTransfer → Updates."
                if !Task.isCancelled {onReady?(file)}
            } catch {
                self.downloadMessage=Task.isCancelled ? "Download cancelled." : (error is WorkerError ? error.localizedDescription : "Unable to download IPA. Check your connection or browse GitHub builds.")
            }
        }
    }
    func cancelDownload(){downloadTask?.cancel()}
    func openDirectSigner(_ build:AvailableAppBuild,liveContainer:Bool=false,open:@escaping @MainActor (URL)->Void) {
        guard !busy else{return}
        guard build.supportsDirectSigner else{return}
        let name=liveContainer ? "LiveContainer" : "Feather"
        openingDirectSigner=true;signerMessage="Preparing "+name+" download…"
        Task { [weak self] in
            guard let self else{return}
            defer{self.openingDirectSigner=false}
            do {
                let link:URL
                if build.isActionsArtifact {
                    guard let token=UpdateTokenStore.load(),!token.isEmpty else{throw WorkerError.invalid("Add an Actions read-only token first.")}
                    let raw=try await ActionsUpdateCheck.rawIPAURL(build:build,token:token)
                    link=try liveContainer ? LiveContainerImportLink.make(raw.absoluteString,allowActions:true) : FeatherImportLink.make(raw.absoluteString,allowActions:true)
                } else if liveContainer {link=try await FeatherUpdateDownload.liveContainerLink(build:build)}
                else {link=try await FeatherUpdateDownload.link(build:build)}
                self.signerMessage="Opening "+name+". Confirm its import prompt if shown."
                open(link)
            } catch {
                self.signerMessage=error is WorkerError ? error.localizedDescription : "Could not prepare the "+name+" download. Try again or import the saved IPA from Files."
            }
        }
    }
    func signerUnavailable(liveContainer:Bool=false) {
        let name=liveContainer ? "LiveContainer" : "Feather"
        signerMessage="Could not open "+name+". Check that it is installed, or import the saved IPA from Files."
    }
    func check() {
        guard !busy else{return}
        checking=true;latest=nil;message=useActions ? "Checking GitHub Actions…" : "Checking public releases…"
        task=Task { [weak self] in
            guard let self else{return}
            defer{self.checking=false;self.task=nil}
            do {
                let result:AvailableAppBuild?
                if self.useActions {
                    guard let token=UpdateTokenStore.load(),!token.isEmpty else{throw WorkerError.invalid("Add an Actions read-only token first.")}
                    result=try await ActionsUpdateCheck.latest(token:token)
                } else {result=try await AppUpdateCheck.latest()}
                try Task.checkCancellation()
                self.latest=result;self.lastChecked=Date()
                self.message=result == nil ? (self.useActions ? "No eligible Actions build available." : "No public release available yet.") : "Build check complete."
            } catch is CancellationError {self.message=""}
            catch {
                if !Task.isCancelled {
                    self.message=error is WorkerError ? error.localizedDescription : "Could not check GitHub builds. Check your connection and try again."
                }
            }
        }
    }
}
@MainActor struct AppUpdatesView:View {
    @AppStorage("privacyMode") private var privacyMode=false
    @AppStorage("uiLanguage") private var uiLanguage="auto"
    private func localized(_ message:String)->String {AppLocalization.message(message,language:uiLanguage)}
    @ObservedObject var monitor:UpdateMonitor
    @State private var signerConfirmation=false
    @State private var tokenInput=""
    @State private var releaseType:PublicReleaseType = .stable
    @State private var confirmPublish=false
    @State private var useLiveContainer=false
    @State private var handoffFile:URL?
    @State private var handoffRequest=0
    @State private var handoffError=false
    @Environment(\.openURL) private var openURL
    private var installedStatus:InstalledReleaseStatus {
        InstalledReleaseStatus.resolve(installed:AppBuild.installed,latest:monitor.latest)
    }
    private var installedColor:Color {
        switch installedStatus {
        case .outdated:return .red
        case .prerelease:return .yellow
        case .current:return .green
        case .unknown,.newerUnpublished:return .secondary
        }
    }
    private var statusLabel:String {
        switch installedStatus {
        case .outdated:return "Update available"
        case .prerelease:return "Up to date · Prerelease"
        case .current:return "You're up to date"
        case .newerUnpublished:return "Installed build is newer than the published release"
        case .unknown:return "Version status unavailable"
        }
    }
    private var statusIcon:String {
        switch installedStatus {
        case .outdated:return "arrow.down.circle"
        case .prerelease:return "exclamationmark.circle"
        case .current:return "checkmark.circle"
        case .unknown,.newerUnpublished:return "info.circle"
        }
    }
    var body:some View {
        List {
            if monitor.developerUpdatesEnabled {
            Section("Developer updates") {
                Picker("Source",selection:Binding(get:{monitor.useActions && monitor.hasLegacyToken},set:{monitor.setActions($0)})) {
                    Text("Public releases").tag(false)
                    Text("GitHub Actions").tag(true)
                        .disabled(!monitor.hasLegacyToken)
                }.disabled(monitor.busy)
                if monitor.hasLegacyToken {
                    Label("GitHub token saved",systemImage:"checkmark.circle.fill").foregroundStyle(.green)
                    Button("Remove token",role:.destructive){monitor.removeLegacyToken()}.disabled(monitor.busy)
                }
                SecureField(monitor.hasLegacyToken ? "Replace GitHub token" : "GitHub token",text:$tokenInput)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().disabled(monitor.busy)
                Button("Save token") {
                    if monitor.saveToken(tokenInput) {tokenInput=""}
                }.disabled(tokenInput.isEmpty || monitor.busy)
                Link("Create a fine-grained token",destination:URL(string:"https://github.com/settings/personal-access-tokens/new")!)
                Text("Select GarlicTransfer-iOS and grant Actions read access for downloads, or read and write access for publishing. Public release downloads do not require a token.").font(.caption).foregroundStyle(.secondary)
                if !monitor.tokenMessage.isEmpty {Text(localized(monitor.tokenMessage)).font(.caption).foregroundStyle(.secondary)}
                Button("Hide developer menu") {
                    tokenInput=""
                    monitor.hideDeveloperUpdates()
                }.disabled(monitor.busy)
            }
            if monitor.canPublish {
            Section("Public publishing") {
                Picker("Release type",selection:$releaseType) {
                    Text("Stable").tag(PublicReleaseType.stable)
                    Text("Prerelease").tag(PublicReleaseType.prerelease)
                }.disabled(monitor.busy)
                Button {confirmPublish=true} label:{
                    HStack {
                        Label("Push Public Update",systemImage:"arrow.up.circle")
                        if monitor.publishing {Spacer();ProgressView()}
                    }
                }.disabled(monitor.busy)
                .confirmationDialog("Publish a public update?",isPresented:$confirmPublish,titleVisibility:.visible) {
                    Button(releaseType == .stable ? "Publish stable release" : "Publish prerelease") {monitor.publish(releaseType)}
                    Button("Cancel",role:.cancel){}
                } message:{
                    Text(releaseType == .stable ? "Build main, run tests and publish a stable release marked as latest if successful." : "Build main, run tests and publish a public testing release if successful.")
                }
                if !monitor.publishMessage.isEmpty {Text(localized(monitor.publishMessage)).font(.caption).foregroundStyle(.secondary)}
                Link(destination:URL(string:"https://github.com/jxz4y/GarlicTransfer-iOS/actions/workflows/ios.yml")!){Label("View publishing progress",systemImage:"safari")}
            }
            }
            }
            Section("Version") {
                LabeledContent("Installed") {
                    Text(AppBuild.display).foregroundStyle(installedColor)
                        .contentShape(Rectangle())
                        .onTapGesture(count:7) {monitor.unlockDeveloperUpdates()}
                }
                if let latest=monitor.latest {
                    LabeledContent("Latest available",value:"\(latest.version.version) (\(latest.version.build))")
                    if AppBuild.installed != nil {
                        Label(LocalizedStringKey(statusLabel),systemImage:statusIcon)
                            .foregroundStyle(installedColor)
                    }
                    Button {monitor.download(latest)} label:{
                        Label("Download IPA",systemImage:"arrow.down.to.line")
                    }.disabled(monitor.busy)
                    if monitor.downloading {
                        if let progress=monitor.downloadProgress {ProgressView(value:progress)}
                        else {ProgressView()}
                        Button("Cancel download",role:.cancel){monitor.cancelDownload()}
                    }
                    if !monitor.downloadMessage.isEmpty {Text(localized(privacyMode ? "Hidden in Privacy mode" : monitor.downloadMessage)).font(.caption).foregroundStyle(.secondary)}
                    Menu {
                        Button {
                            monitor.openSigningApp(latest){file in
                                handoffFile=file
                                handoffRequest+=1
                            }
                        } label:{
                            Label("Choose signing app",systemImage:"square.and.arrow.up")
                        }
                        if latest.supportsDirectSigner {
                            Button {
                                useLiveContainer=false;signerConfirmation=true
                            } label:{
                                Label("Feather (direct download)",systemImage:"arrow.down.to.line")
                            }
                            Button {
                                useLiveContainer=true;signerConfirmation=true
                            } label:{
                                Label("LiveContainer (direct import)",systemImage:"arrow.down.to.line")
                            }
                        }
                    } label:{
                        HStack {
                            Label("Open IPA in signing app",systemImage:"arrow.up.right.square")
                            if monitor.openingDirectSigner {Spacer();ProgressView()}
                        }
                    }.disabled(monitor.busy)
                    .confirmationDialog(useLiveContainer ? "Import in LiveContainer?" : "Download in Feather?",isPresented:$signerConfirmation,titleVisibility:.visible) {
                        Button(useLiveContainer ? "Open in LiveContainer" : "Open in Feather") {
                            let live=useLiveContainer
                            monitor.openDirectSigner(latest,liveContainer:live){url in
                                openURL(url){accepted in
                                    if !accepted {Task { @MainActor in monitor.signerUnavailable(liveContainer:live) }}
                                }
                            }
                        }
                        Button("Cancel",role:.cancel){}
                    } message:{
                        Text(useLiveContainer ? "LiveContainer will receive a temporary IPA download link. Preserve your guest app data when updating. LiveContainer runtime compatibility is unverified." : "Feather will receive a temporary IPA download link. Only install trusted builds.")
                    }
                    if !monitor.signerMessage.isEmpty {Text(localized(privacyMode ? "Hidden in Privacy mode" : monitor.signerMessage)).font(.caption).foregroundStyle(.secondary)}
                    if let file=monitor.localIPA(for:latest) {
                        ShareLink(item:file){Label("Share IPA",systemImage:"square.and.arrow.up")}
                    }
                    Link(destination:latest.page){Label(latest.isActionsArtifact ? "View build on GitHub" : "View release on GitHub",systemImage:"safari")}
                }
                Button {
                    monitor.refreshPublishingAccess()
                    monitor.check()
                } label:{
                    HStack {
                        Label("Check for Updates",systemImage:"arrow.triangle.2.circlepath")
                        if monitor.checking {Spacer();ProgressView()}
                    }
                }.disabled(monitor.busy)
                if let date=monitor.lastChecked {
                    Text("Last checked: "+date.formatted(date:.abbreviated,time:.shortened)).font(.caption).foregroundStyle(.secondary)
                }
                if !monitor.message.isEmpty {Text(localized(privacyMode ? "Hidden in Privacy mode" : monitor.message)).font(.caption).foregroundStyle(.secondary)}
            }
        }.navigationTitle("Updates")
        .onAppear {monitor.refreshPublishingAccess()}
        .background {
            IPADocumentHandoff(file:handoffFile,request:handoffRequest,onUnavailable:{handoffError=true})
                .allowsHitTesting(false)
        }
        .alert("No signing app available",isPresented:$handoffError) {
            Button("OK",role:.cancel){}
        } message:{
            Text("Use Share IPA or import the downloaded file directly inside your signing app from Files → GarlicTransfer → Updates.")
        }
    }
}
