import SwiftUI
import UniformTypeIdentifiers
import Security
import Network
import UIKit
import GarlicCore

private enum Keychain {
    static func query(_ origin:URL)->[String:Any] {
        [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"GarlicTransfer.iOS",kSecAttrAccount as String:origin==OnlineNetworkSettings.defaultOrigin ? "worker" : "worker:"+origin.absoluteString]
    }
    static func load(origin:URL) -> Credentials? {
        var q = query(origin); q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?; guard SecItemCopyMatching(q as CFDictionary,&result) == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(Credentials.self,from:data)
    }
    static func save(_ value: Credentials,origin:URL) throws {
        let data = try JSONEncoder().encode(value)
        let query=query(origin)
        var q = query; q[kSecValueData as String] = data; q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let status = SecItemAdd(q as CFDictionary,nil)
        if status == errSecDuplicateItem { guard SecItemUpdate(query as CFDictionary,[kSecValueData as String:data] as CFDictionary) == errSecSuccess else { throw WorkerError.invalid("Cannot update Keychain") } }
        else if status != errSecSuccess { throw WorkerError.invalid("Cannot save worker credentials in Keychain") }
    }
}
struct Item: Codable, Identifiable {
    let id: UUID
    let filename: String
    let localPath: String
    let operation: GarlicCore.Operation
    let account: String
    var phase: String = "pending"
    var job: Job?
    var output: String?
    var ownerID: String?
    var ownerChecked: Bool?
    var ownerError: String?
    var sourceResultID: UUID?
    var batchID: UUID?
    var targetTitleID: String?
}
@MainActor final class Model: ObservableObject {
    @Published var credentials = Keychain.load(origin:OnlineNetworkSettings.savedOrigin)
    @Published private(set) var garlicSavesAccount:GarlicSavesAccount?
    @Published private(set) var accountStatusLoading=false
    @Published private(set) var accountStatusUnavailable=false
    private var accountStatusChecked:Date?
    private var accountRefreshTask:Task<Void,Never>?
    private var accountRefreshID=UUID()
    private func invalidateAccountStatus() {
        accountRefreshID=UUID()
        accountRefreshTask?.cancel();accountRefreshTask=nil
        garlicSavesAccount=nil;accountStatusChecked=nil
        accountStatusLoading=false;accountStatusUnavailable=false
    }
    func refreshAccountStatus(force:Bool=false)async {
        guard let credential=credentials else{invalidateAccountStatus();return}
        if let existing=accountRefreshTask {await existing.value;return}
        if !force,let checked=accountStatusChecked,Date().timeIntervalSince(checked)<60{return}
        let origin=workerOrigin,key=credential.worker_key,client=api,id=UUID()
        accountRefreshID=id;accountStatusLoading=true
        let task=Task { [weak self] in
            guard let self else{return}
            defer {
                if self.accountRefreshID==id {
                    self.accountStatusLoading=false;self.accountRefreshTask=nil
                }
            }
            do {
                let account=try await client.accountStatus(key:key)
                try Task.checkCancellation()
                guard self.accountRefreshID==id,self.workerOrigin==origin,self.credentials?.worker_key==key else{return}
                self.garlicSavesAccount=account
                self.accountStatusChecked=Date();self.accountStatusUnavailable=false
            } catch {
                guard !Task.isCancelled,self.accountRefreshID==id,self.workerOrigin==origin,self.credentials?.worker_key==key else{return}
                self.garlicSavesAccount=nil
                self.accountStatusChecked=Date();self.accountStatusUnavailable=true
            }
        }
        accountRefreshTask=task
        await task.value
    }
    private func refreshAccountSoon(force:Bool=false) {
        Task { [weak self] in await self?.refreshAccountStatus(force:force) }
    }
    @Published private(set) var useLocalWorker=UserDefaults.standard.bool(forKey:"useLocalJBWorker")
    @Published private(set) var workerOrigin=OnlineNetworkSettings.savedOrigin
    private var localSession:LocalJBSession?
    var canSwitchBackend:Bool {!busy && !searching && queueAvailable && !items.contains{ $0.phase != "done" && ($0.job != nil || $0.phase != "pending") }}
    var localConfig:LocalJBConfiguration? {LocalJBConfiguration.saved}
    var backendReady:Bool {useLocalWorker ? localConfig != nil : credentials != nil}
    private var transferKey:String? {useLocalWorker ? (localConfig == nil ? nil : "") : credentials?.worker_key}
    func selectBackend(local:Bool)throws {
        guard local != useLocalWorker else{return}
        guard canSwitchBackend else{throw WorkerError.invalid("Resolve active or interrupted jobs before changing the Oracle backend.")}
        if local && localConfig==nil {throw WorkerError.invalid("Select an eligible JB PS5 first.")}
        useLocalWorker=local;UserDefaults.standard.set(local,forKey:"useLocalJBWorker")
        status=local ? "Local JB worker selected." : "Remote Oracle selected."
    }
    func localConfigurationChanged(){objectWillChange.send()}
    private func sessionForLocal()throws->LocalJBSession {
        guard let config=localConfig else{throw WorkerError.invalid("Select an eligible JB PS5 in Oracle settings.")}
        if let localSession,localSession.configuration==config{return localSession}
        let session=LocalJBSession(configuration:config);localSession=session;return session
    }
    private func transferAPI()throws->WorkerClient {
        guard useLocalWorker else{return api}
        let session=try sessionForLocal()
        return WorkerClient(origin:workerOrigin,localDeriver:{client,server,deadline in
            try await session.derive(client:client,server:server,deadline:deadline)
        })
    }
    func startLocalHelper() {
        launch(localHelperControl:true) { [self] in
            let session=try sessionForLocal()
            try await session.prepare()
            status="Compatible local helper is ready."
        }
    }
    func stopLocalHelper() {
        launch(localHelperControl:true) { [self] in
            let session=try sessionForLocal()
            try await session.stop(explicit:true)
            status="Local helper shutdown requested."
        }
    }
    private func finishLocalWork()async {
        guard useLocalWorker,let session=localSession,UserDefaults.standard.bool(forKey:"localJBStopAfterWork") else{return}
        do {try await session.stop(explicit:false)}
        catch {recordLog("Local worker","Automatic shutdown: "+error.localizedDescription)}
    }
    @Published private(set) var proxyAddress=OnlineNetworkSettings.savedProxy?.address ?? ""
    @Published private(set) var uiLanguage=UserDefaults.standard.string(forKey:"uiLanguage") ?? "auto"
    var workerDashboard:URL {workerOrigin.appendingPathComponent("dashboard")}
    var canChangeWorkerOrigin:Bool {!busy && queueAvailable && !items.contains(where:{$0.phase != "done"})}
    func setUILanguage(_ value:String) {
        guard AppLocalization.languages.contains(value) else{return}
        uiLanguage=value;UserDefaults.standard.set(value,forKey:"uiLanguage")
    }
    func localized(_ message:String)->String { AppLocalization.message(message,language:uiLanguage) }
    var uiLocale:Locale {
        uiLanguage=="auto" ? .autoupdatingCurrent : Locale(identifier:uiLanguage)
    }
    func setWorkerOrigin(_ raw:String)throws {
        guard canChangeWorkerOrigin else{throw WorkerError.invalid("Finish or resolve queued jobs before changing the server.")}
        let origin=try OnlineNetworkSettings.origin(raw)
        guard origin != workerOrigin else{return}
        workerOrigin=origin
        UserDefaults.standard.set(origin.absoluteString,forKey:OnlineNetworkSettings.originKey)
        invalidateAccountStatus()
        credentials=Keychain.load(origin:origin);authorization=nil
        api=WorkerClient(origin:origin,proxy:OnlineNetworkSettings.savedProxy)
        refreshAccountSoon(force:true)
        status=credentials==nil ? "Authorize this installation on the selected server." : "Server changed."
    }
    func setManualWorkerKey(_ raw:String)throws {
        guard canChangeWorkerOrigin else{throw WorkerError.invalid("Finish or resolve queued jobs before changing the server key.")}
        let key=raw.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !key.isEmpty,key.utf8.count<=4096,key.utf8.allSatisfy({$0>=33 && $0<=126}) else{throw WorkerError.invalid("Enter a valid nonempty server key.")}
        if credentials?.worker_key==key{return}
        let value=Credentials(worker_key:key,installation_id:"",username:nil)
        try Keychain.save(value,origin:workerOrigin)
        invalidateAccountStatus()
        credentials=value;authorization=nil
        refreshAccountSoon(force:true)
        status="Manual server key saved. Not yet verified by the server."
    }
    func setOnlineProxy(_ raw:String)throws {
        guard !busy else{throw WorkerError.invalid("Pause active work before changing the proxy.")}
        let proxy=try OnlineNetworkSettings.proxy(raw)
        proxyAddress=proxy?.address ?? ""
        UserDefaults.standard.set(proxyAddress,forKey:OnlineNetworkSettings.proxyKey)
        api=WorkerClient(origin:workerOrigin,proxy:proxy)
        invalidateAccountStatus();refreshAccountSoon(force:true)
    }
    @Published var authorization: DeviceCode?
    @Published var operation: GarlicCore.Operation = .decrypt
    @Published var account = ""
    @Published private(set) var psnAccounts = PSNAccounts()
    @Published private(set) var accountsError: String?
    private var accountsAvailable = true
    @Published var consoleIP = ""
    @Published var console = "Not discovered"
    @Published var located: [LocatedConsole] = []
    @Published var selectedConsole: LocatedConsole?
    @Published var searching = false
    @Published var pairing = false
    @Published private(set) var downloading = false
    @Published private(set) var downloadStatus = "Ready to browse your paired PS5." { didSet { recordLog("Transfer",downloadStatus) } }
    @Published private(set) var downloadEntries:[ConsoleSaveEntry] = []
    @Published private(set) var downloadProfiles:[ConsoleDownloadProfile] = []
    @Published private(set) var downloadedFiles:[DownloadedFile] = []
    @Published private(set) var downloadPhase = "idle"
    @Published var transferHardware:UInt32 = 3
    private var chosenEntries:[UInt32]?
    private var finishDownload:Bool?
    private var downloadsRoot:URL {directory.appendingPathComponent("Downloads",isDirectory:true)}
    var canDownload:Bool {
        guard let console=selectedConsole else {return false}
        return !busy && !searching && backendReady && ConsoleApprovalStore.exists(console.info.hostID)
    }
    func chooseDownloads(_ ids:[UInt32]) {
        guard downloading,downloadPhase=="select",!ids.isEmpty else {return}
        chosenEntries=ids
        downloadPhase="receiving"
    }
    func endDownload(reboot:Bool) {
        guard downloading,downloadPhase=="finish" || downloadPhase=="select" else {return}
        finishDownload=reboot
        if downloadPhase=="select" {chosenEntries=[]}
        downloadPhase="closing"
    }
    // Store only title IDs, not save names, owners or account information.
    // The console-specific cache lives alongside the existing metadata and
    // is removed by Reset PS5 Metadata.
    private func rememberDestinationTitles(_ entries:[ConsoleSaveEntry],host:String) {
        do {
            let folder=try ConsoleUploadContext.folder(root:downloadsRoot,host:host)
            try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true,attributes:[.protectionKey:FileProtectionType.complete])
            let titles=DestinationTitles.normalized(entries.map(\.titleID))
            try JSONEncoder().encode(titles).write(to:folder.appendingPathComponent("destination-titles.json"),options:[.atomic,.completeFileProtection])
        } catch {recordLog("Transfer","Could not cache destination game titles.")}
    }
    var destinationConsoleTitles:[String] {
        guard let host=selectedConsole?.info.hostID ?? preferredHost,
              let folder=try? ConsoleUploadContext.folder(root:downloadsRoot,host:host) else{return []}
        let file=folder.appendingPathComponent("destination-titles.json")
        guard let size=try? file.resourceValues(forKeys:[.fileSizeKey]).fileSize,size>0,size<=2*1024*1024,
              let bytes=try? Data(contentsOf:file),
              let ids=try? JSONDecoder().decode([String].self,from:bytes) else{return []}
        return DestinationTitles.normalized(ids)
    }
    var destinationDownloadedTitles:[String] {
        DestinationTitles.normalized(downloadedFiles.map(\.title))
    }
    private func waitForSelection(_ entries:[ConsoleSaveEntry],profiles:[ConsoleDownloadProfile],host:String) async throws -> [UInt32] {
        rememberDestinationTitles(entries,host:host)
        downloadEntries=entries;downloadProfiles=profiles;chosenEntries=nil;downloadPhase="select"
        let deadline=Date().addingTimeInterval(240)
        while Date()<deadline {
            try Task.checkCancellation()
            if let selected=chosenEntries {return selected}
            try await Task.sleep(for:.milliseconds(200))
        }
        throw WorkerError.invalid("Selection timed out. If the PS5 is still in Data Transfer mode, restart it from the console before reconnecting.")
    }
    private func waitForFinish() async throws -> Bool {
        if let finishDownload {return finishDownload}
        downloadPhase="finish"
        let deadline=Date().addingTimeInterval(120)
        while Date()<deadline {
            try Task.checkCancellation()
            if let finishDownload {return finishDownload}
            try await Task.sleep(for:.milliseconds(200))
        }
        return false
    }
    func startDownload() {
        guard canDownload,let selected=selectedConsole,let approval=ConsoleApprovalStore.load(selected.info.hostID),let key=transferKey else {return}
        launch { [self] in
            downloading=true;downloadPhase="connecting";downloadEntries=[];downloadProfiles=[];chosenEntries=nil;finishDownload=nil
            defer{downloading=false;downloadPhase="idle";downloadEntries=[];downloadProfiles=[]}
            do {
                try FileManager.default.createDirectory(at:downloadsRoot,withIntermediateDirectories:true,attributes:[.protectionKey:FileProtectionType.completeUntilFirstUserAuthentication])
                let hw=transferHardware
                try await NativeDownload.run(console:selected,approval:approval,hardware:hw,root:downloadsRoot,api:try transferAPI(),key:key,report:{[weak self] message in
                    await MainActor.run {self?.downloadStatus=message;self?.workLease.subtitle(message)}
                },choose:{[weak self] entries,profiles in
                    guard let self else {throw CancellationError()}
                    return try await self.waitForSelection(entries,profiles:profiles,host:selected.info.hostID)
                },onDownloaded:{[weak self] files in
                    await self?.receivedDownloads(files)
                },finish:{[weak self] in
                    guard let self else {throw CancellationError()}
                    return try await self.waitForFinish()
                })
                downloadStatus=finishDownload==true ? "End-session request sent. Wait for the PS5 home screen before reconnecting. Downloaded originals are in Saves." : "Session closed without reboot. If the console is still in Data Transfer mode, restart it before reconnecting. Downloaded originals are in Saves."
                status=downloadStatus
            } catch {
                downloadStatus=error is CancellationError ? "Download stopped. Completed originals are preserved. If the PS5 remains in Data Transfer mode, restart it before reconnecting." : error.localizedDescription
                throw error
            }
        }
    }
    @Published private(set) var lastUploadSelection:Set<UUID>=[]
    @Published private(set) var uploading=false
    @Published private(set) var uploadNeedsPower=false
    @Published private(set) var uploadStatus="Ready to start a prepared transfer."
    @Published private(set) var uploadLogs:[ReportLine]=[]
    @Published private(set) var uploadHistory:[ReportLine]=[]
    private var uploadLogFile:URL {
        FileManager.default.urls(for:.cachesDirectory,in:.userDomainMask)[0]
            .appendingPathComponent("GarlicTransfer",isDirectory:true)
            .appendingPathComponent("upload-log.json")
    }
    private func persistUploadHistory() {
        do {
            try FileManager.default.createDirectory(at:uploadLogFile.deletingLastPathComponent(),withIntermediateDirectories:true,attributes:[.protectionKey:FileProtectionType.complete])
            try JSONEncoder().encode(uploadHistory).write(to:uploadLogFile,options:[.atomic,.completeFileProtection])
        } catch {
            // Cache may be purged or inaccessible while locked. Live logs remain usable.
        }
    }
    private func resetUploadDisplay() {
        uploadLogs=[]
        uploadStatus="Ready to start a prepared transfer."
    }
    var uploadHistoryReport:String {
        "GarlicTransfer iOS \(AppBuild.display) | iOS \(UIDevice.current.systemVersion)\n"+uploadHistory.map{$0.localizedText(language:uiLanguage)}.joined(separator:"\n")
    }
    var uploadReport:String {
        let version=AppBuild.display
        return "GarlicTransfers IOS \(version) | iOS \(UIDevice.current.systemVersion)\n"+uploadLogs.map{$0.localizedText(language:uiLanguage)}.joined(separator:"\n")
    }
    func noteUploadConsoleError(_ value:String) {
        let code=String(value.trimmingCharacters(in:.whitespacesAndNewlines).prefix(100))
        if !code.isEmpty {recordLog("Upload","User-reported PS5 error: "+code)}
    }
    private var uploadPowerConfirmed=false
    private var uploadReviewActive=false
    func setUploadReviewActive(_ active:Bool) {
        if active && !uploadReviewActive && !uploading {resetUploadDisplay()}
        uploadReviewActive=active
        if !active {nextProbe=Date().addingTimeInterval(2)}
    }
    var uploadConsolePaired:Bool {
        guard let console=selectedConsole else{return false}
        return ConsoleApprovalStore.exists(console.info.hostID)
    }
    func uploadBlockers(_ ids:Set<UUID>)->[String] {
        var reasons:[String]=[]
        if ids.isEmpty {reasons.append("Select at least one encrypted or resigned save.")}

        if searching {reasons.append("PS5 discovery is running.")}
        if selectedConsole==nil {reasons.append("Locate and select your PS5.")}
        else if !uploadConsolePaired {reasons.append("Pair the selected PS5 first.")}
        if !backendReady {reasons.append(useLocalWorker ? "Select a JB PS5 in Oracle settings." : "Authorize GarlicSaves in Settings.")}
        if busy {reasons.append("Another operation is running.")}
        return reasons
    }
    func canStartUpload(_ ids:Set<UUID>)->Bool {uploadBlockers(ids).isEmpty}
    func confirmUploadPower() {
        guard uploading,uploadNeedsPower,!uploadPowerConfirmed else{return}
        uploadPowerConfirmed=true;uploadNeedsPower=false
        recordLog("Upload","[Command] Manual source power confirmation.")
    }
    private func waitUploadPower() async throws {
        uploadNeedsPower=true;uploadPowerConfirmed=false
        defer{uploadNeedsPower=false}
        // Monotonic timer; manual Continue releases the same one-shot gate.
        // No detached timer or duplicate confirmation can outlive this request.
        let clock=ContinuousClock()
        let end=clock.now.advanced(by:.seconds(1))
        while clock.now<end {
            try Task.checkCancellation()
            if uploadPowerConfirmed{return}
            try await clock.sleep(until:min(end,clock.now.advanced(by:.milliseconds(50))))
        }
        try Task.checkCancellation()
        if !uploadPowerConfirmed {
            uploadPowerConfirmed=true
            recordLog("Upload","[Command] Automatic source power confirmation after 1 second.")
        }
    }
    func startUpload(_ ids:Set<UUID>,destinationTitle:String="") {
        guard canStartUpload(ids),let console=selectedConsole,let approval=ConsoleApprovalStore.load(console.info.hostID),let key=transferKey else{return}
        lastUploadSelection=ids
        resetUploadDisplay()
        launch { [self] in
            uploading=true;uploadStatus="Preparing and validating selected saves…"
            recordLog("Upload","--- New upload attempt: \(ids.count) selected results ---")
            defer{uploading=false;uploadNeedsPower=false;uploadPowerConfirmed=false}
            do {
                let package=try await prepareUploadLibrary(ids,destinationTitle:destinationTitle)
                defer{try? FileManager.default.removeItem(at:package.root)}
                try Task.checkCancellation()
                recordLog("Upload","Prepared \(package.count) images, \(package.bytes) bytes, catalogue integrity check passed.")
                try await NativeUpload.run(package:package,console:console,approval:approval,api:try transferAPI(),key:key,report:{[weak self] message in
                    await MainActor.run {self?.uploadStatus=message;self?.recordLog("Upload",message);self?.workLease.subtitle(message)}
                },waitPower:{[weak self] in
                    guard let self else{throw CancellationError()}
                    try await self.waitUploadPower()
                })
                status=uploadStatus
            } catch {
                uploadStatus=error is CancellationError ? "Upload stopped. Console may contain partial changes. Check PS5 before trying again." : error.localizedDescription
                recordLog("Upload",uploadStatus);throw error
            }
        }
    }
    private func prepareUploadLibrary(_ ids:Set<UUID>,destinationTitle:String) async throws ->PreparedUpload {
        let selected=items.filter{ids.contains($0.id)}
        guard !selected.isEmpty,selected.count==ids.count,selected.allSatisfy({$0.phase=="done" && $0.operation != .decrypt}) else{throw WorkerError.invalid("Select completed encrypted results")}
        guard let console=selectedConsole else{throw WorkerError.invalid("Locate the paired PS5 first")}
        let context=try ConsoleUploadContext.load(root:downloadsRoot,host:console.info.hostID)
        let title=destinationTitle.trimmingCharacters(in:.whitespacesAndNewlines).uppercased()
        let root=directory.appendingPathComponent("UploadStaging",isDirectory:true)
        var inputs:[UploadPreparationInput]=[]
        var external:[ExternalUploadInput]=[]
        for item in selected {
            guard let url=resultURL(item),AccountID.valid(item.account) else{throw WorkerError.invalid("Missing encrypted result or target account.")}
            external.append(ExternalUploadInput(result:url,account:item.account.lowercased()))
            var current=item,seen=Set<UUID>()
            while current.operation != .decrypt {
                guard seen.insert(current.id).inserted,current.targetTitleID==nil,
                    let id=current.sourceResultID,let parent=items.first(where:{$0.id==id}) else{break}
                current=parent
            }
            if current.operation == .decrypt,let owner=current.ownerID,owner.lowercased()==item.account.lowercased(),
                let originalID=current.sourceResultID,let original=downloadedFiles.first(where:{$0.id==originalID}) {
                let manifest=downloadedURL(original).deletingLastPathComponent().appendingPathComponent("manifest.json")
                inputs.append(UploadPreparationInput(original:original,result:url,originalManifest:manifest))
            }
        }
        uploadStatus="Preparing transfer catalogue and images…"
        recordLog("Upload",uploadStatus)
        let useOriginal=title.isEmpty && inputs.count==selected.count && inputs.first.map{first in inputs.allSatisfy{$0.originalManifest==first.originalManifest && $0.original.owner==first.original.owner && $0.original.title==first.original.title}}==true
        if useOriginal {
            let originals=inputs
            let work=Task.detached(priority:.utility){try UploadLibrary.prepare(originals,root:root,context:context)}
            return try await withTaskCancellationHandler(operation:{try await work.value},onCancel:{work.cancel()})
        }
        guard SaveOwner.validTitle(title) else{throw WorkerError.invalid("Enter the destination PS5 title ID (PPSA followed by five digits) for imported or re-signed saves.")}
        guard selected.allSatisfy({$0.targetTitleID==nil || $0.targetTitleID==title}) else{throw WorkerError.invalid("The selected re-region result has a different destination title.")}
        let results=external
        let work=Task.detached(priority:.utility){try UploadLibrary.prepareExternal(results,title:title,root:root,context:context)}
        return try await withTaskCancellationHandler(operation:{try await work.value},onCancel:{work.cancel()})
    }
    func downloadedURL(_ file:DownloadedFile)->URL {directory.appendingPathComponent(file.relativePath)}
    func queueDownloaded(_ file:DownloadedFile) {
        guard !busy,queueAvailable else {return}
        do {
            guard file.size>0,file.size<=UInt64(WorkerClient.maxInput),!file.name.isEmpty,file.name != ".",file.name != "..",!file.name.contains("/"),!file.name.contains("\\") else {throw WorkerError.invalid("This file cannot be submitted to the current 80 MiB PS5 worker interface.")}
            let original=downloadedURL(file)
            guard let size=try original.resourceValues(forKeys:[.fileSizeKey]).fileSize,UInt64(size)==file.size else {throw WorkerError.invalid("Downloaded original missing or size changed.")}
            if items.contains(where:{$0.sourceResultID==file.id && $0.operation == .decrypt}) {status="This download is already queued for decryption.";return}
            let id=UUID(),folder=directory.appendingPathComponent(id.uuidString,isDirectory:true)
            try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:false,attributes:[.protectionKey:FileProtectionType.completeUntilFirstUserAuthentication])
            let local=folder.appendingPathComponent(file.name)
            do {
                try FileManager.default.copyItem(at:original,to:local)
                try FileManager.default.setAttributes([.protectionKey:FileProtectionType.completeUntilFirstUserAuthentication],ofItemAtPath:local.path)
                var item=Item(id:id,filename:"\(file.gameName) / \(file.name)",localPath:"\(id.uuidString)/\(file.name)",operation:.decrypt,account:"")
                item.sourceResultID=file.id
                appendToQueue(item)
                do{try persist()}catch{items.removeLast();throw error}
                operation = .decrypt
                status="Downloaded save queued. Start decryption from Saves."
            } catch {try? FileManager.default.removeItem(at:folder);throw error}
        } catch {status=error.localizedDescription}
    }
    private func restoreDownloadedFiles() {
        struct StoredManifest:Decodable {let files:[DownloadedFile]}
        guard let folders=try? FileManager.default.contentsOfDirectory(at:downloadsRoot,includingPropertiesForKeys:[.isDirectoryKey],options:[.skipsHiddenFiles]) else {return}
        var recovered:[DownloadedFile]=[]
        for folder in folders {
            guard UUID(uuidString:folder.lastPathComponent) != nil,
                let bytes=try? Data(contentsOf:folder.appendingPathComponent("manifest.json")),
                let manifest=try? JSONDecoder().decode(StoredManifest.self,from:bytes) else {continue}
            for file in manifest.files {
                let expected="Downloads/\(folder.lastPathComponent)/\(file.id.uuidString)"
                guard file.relativePath==expected,FileManager.default.fileExists(atPath:directory.appendingPathComponent(expected).path) else {continue}
                recovered.append(file)
            }
        }
        downloadedFiles=recovered
    }
    @Published var pairingStatus = "" { didSet { recordLog("Pairing",pairingStatus) } }
    @Published var items: [Item] = []
    @Published var status = "Ready" { didSet { recordLog("Activity",status) } }
    @Published var busy = false
    @Published private(set) var keepAwake = UserDefaults.standard.object(forKey:"keepAwakeDuringWork") as? Bool ?? true
    @Published private(set) var backgroundWork = UserDefaults.standard.object(forKey:"backgroundWork") as? Bool ?? true
    @Published private(set) var manualProcessingMode=QueueProcessingMode(rawValue:UserDefaults.standard.string(forKey:"queueProcessingMode") ?? "")
    var hasVerifiedPriority:Bool {garlicSavesAccount?.activePriority() ?? false}
    var accountDefaultProcessingMode:QueueProcessingMode { .accountDefault(priority:hasVerifiedPriority) }
    var processingMode:QueueProcessingMode {
        .preferred(priority:hasVerifiedPriority,manual:manualProcessingMode)
    }
    @Published private(set) var queueMessages:[UUID:String]=[:]
    func setProcessingMode(_ mode:QueueProcessingMode) {
        guard !busy else{return}
        manualProcessingMode=mode
        UserDefaults.standard.set(mode.rawValue,forKey:"queueProcessingMode")
    }
    func resetProcessingMode() {
        guard !busy else{return}
        manualProcessingMode=nil
        UserDefaults.standard.removeObject(forKey:"queueProcessingMode")
    }
    private var submissionRetryDate:Date {
        get {Date(timeIntervalSince1970:UserDefaults.standard.double(forKey:"workerSubmissionRetryDate"))}
        set {UserDefaults.standard.set(newValue.timeIntervalSince1970,forKey:"workerSubmissionRetryDate")}
    }
    func queueMessage(_ item:Item)->String {
        if let message=queueMessages[item.id] {return message}
        if QueueRecovery.isUnconfirmed(phase:item.phase,hasJob:item.job != nil) {return busy ? "Submitting…" : "Submission unconfirmed"}
        if item.phase=="local-interrupted" {return busy ? "Processing locally…" : "Local job interrupted · restart from input"}
        if item.phase=="known" {return busy ? "Accepted" : "Accepted · resumable"}
        return item.phase.capitalized
    }
    var queueDisplayStatus:String {
        let pending=pendingQueue(operation)
        if !busy && status=="Ready" && !pending.isEmpty {
            if pending.contains(where:{QueueRecovery.isUnconfirmed(phase:$0.phase,hasJob:$0.job != nil)}) {
                return "Submission needs recovery. Resume accepted jobs or resolve the unconfirmed file below."
            }
            return "\(pending.count) save(s) waiting to resume."
        }
        return status
    }
    private func reportQueueItem(_ id:UUID,_ message:String) {
        if queueMessages[id] != message {queueMessages[id]=message}
    }
    private let workLease=WorkExecutionLease()
    private var resumeAfterBackground:GarlicCore.Operation?
    private var expiredWork=false
    func setKeepAwake(_ value:Bool) {
        keepAwake=value;UserDefaults.standard.set(value,forKey:"keepAwakeDuringWork")
        UIApplication.shared.isIdleTimerDisabled=busy && foreground && value
    }
    func setBackgroundWork(_ value:Bool) {
        guard !busy else{return}
        backgroundWork=value;UserDefaults.standard.set(value,forKey:"backgroundWork")
        if !value {resumeAfterBackground=nil}
    }
    private func resumeIfInterrupted() {
        guard foreground,!busy,backgroundWork,let op=resumeAfterBackground else{return}
        resumeAfterBackground=nil
        let pending=currentBatch(op).filter{$0.phase != "done"}
        guard !useLocalWorker,credentials != nil,!pending.isEmpty else{return}
        guard pending.contains(where:{$0.job != nil}) else{return}
        operation=op
        recordLog("Background","Resuming known worker job after background interruption")
        runQueue(op)
    }
    @Published private(set) var logs: [ReportLine] = []
    @Published private(set) var theme = MobileTheme(rawValue:UserDefaults.standard.string(forKey:"mobileTheme") ?? "") ?? .chill
    @Published private(set) var localSkins=LocalSkins.load()
    @Published private(set) var skinStatus=""
    @Published private(set) var importingSkin=false
    var activeSkin:LocalSkin? {localSkins.selected}
    func reportSkinEvent(_ message:String) {
        skinStatus=message
        recordLog("Skins",message)
    }
    func importSkinFile(_ url:URL) {
        guard !importingSkin else{return}
        // Stage while the picker still owns the copied document.
        do {
            let staged=try LocalSkins.stage(url)
            importSkinBatch([staged],removeStaged:true)
        } catch {reportSkinEvent("Could not copy selected skin: "+error.localizedDescription)}
    }
    func prepareSkinFolder() {
        do {_=try LocalSkins.inbox()}
        catch {reportSkinEvent("Could not create Skins folder: "+error.localizedDescription)}
    }
    func importSkinFolder() {
        guard !importingSkin else{return}
        do {
            let urls=try LocalSkins.inboxFiles()
            guard !urls.isEmpty else {
                reportSkinEvent("No ZIP or JSON files found in Files → On My iPhone → GarlicTransfer → Skins.")
                return
            }
            importSkinBatch(urls,removeStaged:false)
        } catch {reportSkinEvent("Could not read Skins folder: "+error.localizedDescription)}
    }
    private func importSkinBatch(_ urls:[URL],removeStaged:Bool) {
        guard !importingSkin else{return}
        importingSkin=true;reportSkinEvent("Reading \(urls.count) skin file(s)…")
        Task { [weak self] in
            defer{
                if removeStaged {for url in urls {try? FileManager.default.removeItem(at:url)}}
            }
            guard let self else{return}
            defer{self.importingSkin=false}
            var imported=0,duplicates=0,failures:[String]=[]
            for url in urls {
                do {
                    let skins=try await Task.detached(priority:.utility){try LocalSkins.read(url)}.value
                    var next=self.localSkins
                    var added=0,skipped=0
                    for skin in skins {
                        if next.skins.contains(where:{$0.definition==skin.definition && $0.mascot==skin.mascot}) {
                            skipped+=1;continue
                        }
                        // Upgrade a previously imported copy that lacked desktop brand artwork.
                        if skin.mascot != nil,skin.definition.brandLogo != nil,
                           let index=next.skins.firstIndex(where:{ old in
                               let x=old.definition,y=skin.definition
                               return old.mascot==nil && x.brandLogo==nil && x.name==y.name &&
                                   x.version==y.version && x.mode==y.mode && x.background==y.background &&
                                   x.card==y.card && x.accent==y.accent && x.mascot==y.mascot &&
                                   x.desktopLayout==y.desktopLayout && x.adjusted==y.adjusted
                           }) {
                            next.skins[index]=LocalSkin(id:next.skins[index].id,definition:skin.definition,mascot:skin.mascot)
                            added+=1;continue
                        }
                        guard next.skins.count<LocalSkins.capacity else{throw WorkerError.invalid("Up to 24 imported skins are supported. Remove an unused skin first.")}
                        next.skins.append(skin);added+=1
                    }
                    if added>0 {try next.persist();self.localSkins=next}
                    imported+=added;duplicates+=skipped
                } catch {failures.append(error.localizedDescription)}
            }
            var message="Imported \(imported) skin(s)."
            if duplicates>0 {message+=" \(duplicates) already imported."}
            if imported>0 {message+=" Tap a skin to apply."}
            if let first=failures.first {message+=" \(failures.count) file(s) failed: "+first}
            self.reportSkinEvent(message)
        }
    }
    func selectSkin(_ id:UUID) {
        guard let skin=localSkins.skins.first(where:{$0.id==id}) else{return}
        var next=localSkins;next.selectedID=id
        do {
            try next.persist();localSkins=next;resetCustomAccent()
            setAppearanceMode(skin.scheme == .light ? .light : .dark)
            skinStatus=skin.definition.adjusted ? "Applied with contrast adjustments for readability." : "Applied "+skin.definition.name+"."
        } catch {skinStatus=error.localizedDescription}
    }
    func removeSkin(_ id:UUID) {
        var next=localSkins
        next.skins.removeAll{$0.id==id}
        if next.selectedID==id {next.selectedID=nil}
        do {try next.persist();localSkins=next;skinStatus="Skin removed."}
        catch {skinStatus=error.localizedDescription}
    }
    @Published private(set) var appearanceMode=AppearanceMode(rawValue:UserDefaults.standard.string(forKey:"appearanceMode") ?? "") ?? .system
    @Published private(set) var customAccentHex:Int? = {
        guard let value=UserDefaults.standard.object(forKey:"customAccentHex") as? Int,(0...0xffffff).contains(value) else{return nil}
        return value
    }()
    var effectiveAccent:Color {
        guard let value=customAccentHex else{return activeSkin?.accent ?? theme.accent}
        return Color(red:Double((value>>16)&255)/255,green:Double((value>>8)&255)/255,blue:Double(value&255)/255)
    }
    func setAppearanceMode(_ mode:AppearanceMode) {
        appearanceMode=mode
        UserDefaults.standard.set(mode.rawValue,forKey:"appearanceMode")
    }
    func setCustomAccent(_ color:Color) {
        var red:CGFloat=0,green:CGFloat=0,blue:CGFloat=0,alpha:CGFloat=0
        guard UIColor(color).getRed(&red,green:&green,blue:&blue,alpha:&alpha) else{return}
        func channel(_ value:CGFloat)->Int {Int((min(1,max(0,value))*255).rounded())}
        let value=(channel(red)<<16)|(channel(green)<<8)|channel(blue)
        customAccentHex=value
        UserDefaults.standard.set(value,forKey:"customAccentHex")
    }
    func resetCustomAccent() {
        customAccentHex=nil
        UserDefaults.standard.removeObject(forKey:"customAccentHex")
    }
    @Published private(set) var runningOperation: GarlicCore.Operation?
    private var logFile: URL { directory.appendingPathComponent("diagnostic-log.json") }
    func setTheme(_ value:MobileTheme) {
        if activeSkin != nil {
            var next=localSkins;next.selectedID=nil
            do {try next.persist();localSkins=next}
            catch {skinStatus=error.localizedDescription;return}
        }
        theme=value
        UserDefaults.standard.set(value.rawValue,forKey:"mobileTheme")
        resetCustomAccent()
        if value == .neon {setAppearanceMode(.dark)}
    }
    private func recordLog(_ category:String,_ message:String) {
        guard !message.isEmpty else{return}
        var safe=message
        var secrets=items.flatMap{[$0.account,$0.ownerID ?? "",$0.job?.job_token ?? ""]}
        secrets.append(contentsOf:[credentials?.worker_key ?? "",authorization?.user_code ?? "",authorization?.device_code ?? ""])
        for secret in secrets where !secret.isEmpty {safe=safe.replacingOccurrences(of:secret,with:"[redacted]",options:.caseInsensitive)}
        safe=ReportLine.redact(safe)
        let line=ReportLine(date:Date(),category:category,message:safe)
        if category=="Upload" {
            if uploadLogs.last?.message==safe {return}
            uploadLogs.append(line)
            uploadHistory.append(line)
            if uploadLogs.count>500 {uploadLogs.removeFirst(uploadLogs.count-500)}
            if uploadHistory.count>500 {uploadHistory.removeFirst(uploadHistory.count-500)}
            persistUploadHistory()
            return
        }
        if logs.last?.category==category && logs.last?.message==safe {return}
        logs.append(line)
        if logs.count>500 {logs.removeFirst(logs.count-500)}
        if let data=try? JSONEncoder().encode(logs) {try? data.write(to:logFile,options:[.atomic,.completeFileProtection])}
    }
    func clearLogs() {logs=[];try? FileManager.default.removeItem(at:logFile)}
    func clearUploadHistory() {
        guard canClearCache else{return}
        do {
            if FileManager.default.fileExists(atPath:uploadLogFile.path) {
                try FileManager.default.removeItem(at:uploadLogFile)
            }
            uploadHistory=[]
            resetUploadDisplay()
        } catch {cacheStatus="Could not clear upload history: "+error.localizedDescription}
    }
    var reportText:String {
        let version=AppBuild.display
        return "GarlicTransfer iOS \(version) | iOS \(UIDevice.current.systemVersion)\n"+logs.map{$0.localizedText(language:uiLanguage)}.joined(separator:"\n")
    }
    func currentBatch(_ op:GarlicCore.Operation)->[Item] {
        let matching=items.filter{$0.operation==op}
        guard let latest=matching.last else{return []}
        if let id=latest.batchID {return matching.filter{$0.batchID==id}}
        let incomplete=matching.filter{$0.phase != "done"}
        return incomplete.isEmpty ? matching : incomplete
    }
    func batchProgress(_ op:GarlicCore.Operation)->(done:Int,total:Int) {
        let batch=currentBatch(op)
        let done=batch.filter{$0.phase=="done"}.count
        // Completed batches remain in history, but are no longer active.
        if done==batch.count && runningOperation != op {return (0,0)}
        return (done,batch.count)
    }
    private func appendToQueue(_ item:Item) {
        var next=item
        let pending=items.indices.filter{items[$0].operation==item.operation && items[$0].phase != "done"}
        let batch=pending.compactMap{items[$0].batchID}.last ?? UUID()
        for i in pending {items[i].batchID=batch}
        next.batchID=batch;items.append(next)
    }
    func pendingQueue(_ op:GarlicCore.Operation)->[Item] {
        currentBatch(op).filter{$0.phase != "done"}
    }
    func canRemoveQueueItem(_ item:Item)->Bool {
        !busy && queueAvailable && QueueRecovery.canRemoveLocally(phase:item.phase,hasOutput:item.output != nil,hasDependents:!linkedSaveIDs(item.id).isEmpty)
    }
    func removableQueueIDs(_ op:GarlicCore.Operation)->Set<UUID> {
        Set(pendingQueue(op).filter{canRemoveQueueItem($0) && $0.phase=="pending" && $0.job==nil}.map(\.id))
    }
    func canRetryUnconfirmed(_ item:Item)->Bool {
        !busy && queueAvailable && item.output==nil && QueueRecovery.isUnconfirmed(phase:item.phase,hasJob:item.job != nil)
    }
    func retryUnconfirmed(_ id:UUID) {
        guard let i=items.firstIndex(where:{$0.id==id}),canRetryUnconfirmed(items[i]) else{return}
        let old=items[i]
        items[i].phase="pending"
        do {
            try persist()
            status="Submission reset. Tap Start / resume queue."
            recordLog("Queue","User confirmed retry of an unconfirmed submission. Original file retained; remote acceptance was not verified.")
        } catch {items[i]=old;status="Recovery failed: "+error.localizedDescription}
    }
    func queueRemovalDescription(_ ids:Set<UUID>)->String {
        let selected=items.filter{ids.contains($0.id)}
        let warning=selected.contains{ $0.job != nil || $0.phase != "pending" }
        return "Remove \(selected.count) save(s) from this device's queue? Original files and completed results are kept."+(warning ? " A server job may already exist. This does not cancel it or recover its result." : "")
    }
    func removeQueueItems(_ ids:Set<UUID>) {
        guard !busy,queueAvailable,!ids.isEmpty else{return}
        let removed=items.filter{ids.contains($0.id)}
        guard removed.count==ids.count,removed.allSatisfy({canRemoveQueueItem($0)}) else {
            status="Cannot remove the selected queue items while work is active or if they have linked results."
            return
        }
        do {
            // The queue owns a private input copy, not the original or any
            // completed parent result. Commit the queue before deleting it.
            for item in removed {
                let parts=item.localPath.split(separator:"/",omittingEmptySubsequences:false)
                guard parts.count==2,parts[0]==Substring(item.id.uuidString),
                      !parts[1].isEmpty,parts[1] != ".",parts[1] != ".." else {
                    throw WorkerError.invalid("Invalid queued input path.")
                }
            }
            let previous=items
            items.removeAll{ids.contains($0.id)}
            do {try persist()} catch {items=previous;throw error}
            var failures=0
            for item in removed {
                let folder=directory.appendingPathComponent(item.id.uuidString,isDirectory:true)
                if FileManager.default.fileExists(atPath:folder.path) {
                    do {try FileManager.default.removeItem(at:folder)} catch {failures+=1}
                }
            }
            let count=removed.count
            let remaining=pendingQueue(operation).count
            status=remaining==0 ? "Ready" : "\(remaining) save(s) queued."
            if failures>0 {status="Removed \(count) queued save(s), but some private input copies could not be cleaned up."}
            recordLog("Queue","Removed \(count) local queue item(s). No remote cancellation requested. Original files and completed results kept. Cleanup warnings: \(failures).")
        } catch {status="Queue removal failed: "+error.localizedDescription;recordLog("Queue",status)}
    }
    var queueableDownloads:[DownloadedFile] {
        downloadedFiles.filter{file in
            file.size>0 && file.size<=UInt64(WorkerClient.maxInput) &&
            !items.contains(where:{$0.sourceResultID==file.id && $0.operation == .decrypt})
        }
    }
    func queueAllDownloads() {
        guard !busy else{return}
        let candidates=queueableDownloads,before=items.count
        for file in candidates {queueDownloaded(file)}
        status="Queued \(items.count-before) downloaded files for decryption. \(candidates.count-(items.count-before)) could not be queued."
    }
    func exportResults(_ op:GarlicCore.Operation)->[URL] {
        items.filter{$0.operation==op && $0.phase=="done"}.compactMap{resultURL($0)}
    }
    private lazy var api = WorkerClient(origin:workerOrigin,proxy:OnlineNetworkSettings.savedProxy)
    private var task: Task<Void,Never>?
    private var probeGeneration = UUID()
    @Published private(set) var autoReconnect = UserDefaults.standard.object(forKey:"autoReconnectPS5") as? Bool ?? true
    private var reconnectLoop: Task<Void,Never>?
    private var foreground = false
    private var preferredHost: String? {
        let defaults=UserDefaults.standard
        let host=defaults.string(forKey:"lastPS5HostID")
        if let host,!ConsoleInfo.isTransferSource(hostID:host) {return host.lowercased()}
        if let paired=defaults.string(forKey:"lastPairedPS5HostID"),!ConsoleInfo.isTransferSource(hostID:paired) {return paired.lowercased()}
        return nil
    }
    private var nextProbe = Date.distantPast
    private var lastFullScan = Date.distantPast
    func setAutoReconnect(_ enabled:Bool) {
        autoReconnect=enabled
        UserDefaults.standard.set(enabled,forKey:"autoReconnectPS5")
        setForeground(foreground)
    }
    func setForeground(_ active:Bool) {
        foreground=active
        UIApplication.shared.isIdleTimerDisabled=active && busy && keepAwake
        if active {refreshAccountSoon();resumeIfInterrupted()}
        reconnectLoop?.cancel()
        reconnectLoop=nil
        guard active,autoReconnect else { return }
        nextProbe = .distantPast
        reconnectLoop=Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if !self.uploadReviewActive && !self.busy && !self.searching && !self.pairing && Date() >= self.nextProbe {
                    self.discover(automatic:true)
                }
                do { try await Task.sleep(for:.seconds(2)) } catch { return }
            }
        }
    }
    var canClearCache:Bool {!busy && !searching && !pairing && !publishingFiles}
    @Published private(set) var cacheStatus=""
    func clearLocalCache() {
        guard canClearCache else{return}
        // Only explicitly regenerable app-owned data. Never touch queue
        // checkpoints, original downloads, results, accounts or receipts.
        let fm=FileManager.default
        let targets=[directory.appendingPathComponent("UploadStaging",isDirectory:true),
                     directory.appendingPathComponent("FilePublicationStaging",isDirectory:true)]
        var failures=0
        for url in targets {
            if fm.fileExists(atPath:url.path) {
                do {try fm.removeItem(at:url)} catch {failures+=1}
            }
        }
        do {
            if fm.fileExists(atPath:uploadLogFile.path){try fm.removeItem(at:uploadLogFile)}
            uploadHistory=[]
            resetUploadDisplay()
        } catch {failures+=1}
        URLCache.shared.removeAllCachedResponses()
        cacheStatus=failures==0 ? "Local cache and upload logs cleared. PS5 metadata and pairing retained." : "Cache partially cleared. Some temporary files could not be removed."
        recordLog("Cache",cacheStatus)
    }
    private var metadataResetHost:String? {selectedConsole?.info.hostID ?? preferredHost}
    var canResetPS5Metadata:Bool {
        canClearCache && metadataResetHost != nil
    }
    func resetPS5Metadata() {
        guard canResetPS5Metadata,let host=metadataResetHost else{return}
        do {
            let folder=try ConsoleUploadContext.folder(root:downloadsRoot,host:host)
            let fm=FileManager.default
            if fm.fileExists(atPath:folder.path) {try fm.removeItem(at:folder)}
            cacheStatus="PS5 metadata reset. Browse the PS5 save list once before uploading again."
        } catch {
            cacheStatus="Could not reset PS5 metadata: "+error.localizedDescription
        }
        recordLog("Cache",cacheStatus)
    }
    private var directory: URL { FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("GarlicTransfer",isDirectory:true) }
    private lazy var publicLibrary=PublicSaveLibrary(privateRoot:directory)
    private var didPublishExisting=false
    @Published private(set) var publishingFiles=false
    @Published private(set) var filesStatus="Completed saves are copied to Files → On My iPhone → GarlicTransfer. Decrypted console saves are grouped by game."
    func publishExistingFiles(once:Bool=false) {
        guard !publishingFiles, !once || !didPublishExisting else{return}
        didPublishExisting=true
        publishingFiles=true
        let downloads=downloadedFiles
        let results=items.filter{$0.phase=="done"}
        Task { [weak self] in
            guard let self else{return}
            defer{self.publishingFiles=false}
            do {try await self.publicLibrary.initialize()}
            catch {self.filesStatus=error.localizedDescription;self.recordLog("Files",self.filesStatus);return}
            var failures=0
            for file in downloads {if !(await self.publishDownload(file)) {failures+=1}}
            for item in results {if !(await self.publishResult(item)) {failures+=1}}
            self.filesStatus=failures==0 ? "Files folders ready. Decrypted saves are grouped by game or import batch. Moved or deleted copies are not recreated." : "Files updated with \(failures) publication warnings. See Activity Log."
        }
    }
    @discardableResult private func publishDownload(_ file:DownloadedFile) async -> Bool {
        do {
            let batch=downloadedURL(file).deletingLastPathComponent().lastPathComponent
            try await publicLibrary.publishDownload(id:file.id,source:downloadedURL(file),filename:file.name,game:file.gameName,titleID:file.title,owner:file.displayOwner,batch:batch)
            return true
        } catch {recordLog("Files","Download copy failed: \(error.localizedDescription)");return false}
    }
    // Use the original console title ID, not the display filename, to
    // group slots belonging to the same game. Imported files lack that
    // metadata; group those by the actual queue batch instead.
    private func decryptedGroup(_ item:Item)->String? {
        guard item.operation == .decrypt else{return nil}
        if let download=downloadedFiles.first(where:{$0.id==item.sourceResultID}) {
            return "\(download.gameName.prefix(55)) - \(download.title)"
        }
        if let batch=item.batchID {return "Imported batch - "+batch.uuidString}
        return "Imported saves"
    }
    @discardableResult private func publishResult(_ item:Item) async -> Bool {
        guard let url=resultURL(item) else{return false}
        do {
            if item.operation == .decrypt,let group=decryptedGroup(item) {
                let slot=downloadedFiles.first(where:{$0.id==item.sourceResultID})?.name ?? item.filename
                try await publicLibrary.publishWorkspace(id:item.id,source:url,label:item.filename,gameGroup:group,slot:slot)
                return true
            }
            if let warning=try await publicLibrary.publishResult(id:item.id,source:url,operation:item.operation.rawValue,label:item.filename,gameGroup:decryptedGroup(item)) {
                recordLog("Files",warning);filesStatus=warning;return false
            }
            return true
        } catch {recordLog("Files","Result copy failed: \(error.localizedDescription)");filesStatus="Some results could not be copied. Use Publish existing saves in Settings.";return false}
    }
    private func receivedDownloads(_ files:[DownloadedFile]) async {
        downloadedFiles.append(contentsOf:files)
        workLease.subtitle("Downloaded \(files.count) files. Select more saves or finish.")
        if UIApplication.shared.isProtectedDataAvailable {for file in files {await publishDownload(file)}}
    }
    private var checkpoint: URL { directory.appendingPathComponent("queue.json") }
    private var accountsFile: URL { directory.appendingPathComponent("psn-accounts.json") }
    init() {
        do {
            try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true,attributes:[.protectionKey:FileProtectionType.completeUntilFirstUserAuthentication])
            if FileManager.default.fileExists(atPath:checkpoint.path) { items = try JSONDecoder().decode([Item].self,from:Data(contentsOf:checkpoint)) }
        } catch { status = "Cannot read queue: \(error.localizedDescription)"; queueAvailable = false }
        do {
            if FileManager.default.fileExists(atPath:accountsFile.path) {
                psnAccounts = try JSONDecoder().decode(PSNAccounts.self,from:Data(contentsOf:accountsFile))
            }
        } catch {
            accountsAvailable = false
            accountsError = "Saved accounts could not be read. Existing data was preserved."
        }
        restoreDownloadedFiles()
        let defaults=UserDefaults.standard
        if let cached=defaults.string(forKey:"lastPS5HostID"),ConsoleInfo.isTransferSource(hostID:cached) {
            // Recover from an earlier build selecting the desktop source.
            // Do not delete any Keychain approvals or downloaded saves.
            defaults.removeObject(forKey:"lastPS5HostID")
            defaults.removeObject(forKey:"lastPS5IPv4")
        }
        consoleIP=defaults.string(forKey:"lastPS5IPv4") ?? ""
        if let bytes=try? Data(contentsOf:uploadLogFile),let saved=try? JSONDecoder().decode([ReportLine].self,from:bytes) {
            uploadHistory=Array(saved.filter{$0.category=="Upload"}.suffix(500))
        }
        if let bytes=try? Data(contentsOf:logFile),let saved=try? JSONDecoder().decode([ReportLine].self,from:bytes) {
            let oldUploads=saved.filter{$0.category=="Upload"}
            let known=Set(uploadHistory.map(\.id))
            if !oldUploads.isEmpty {
                uploadHistory=Array((oldUploads.filter{!known.contains($0.id)}+uploadHistory).sorted{$0.date<$1.date}.suffix(500))
                persistUploadHistory()
            }
            logs=Array(saved.filter{$0.category != "Upload"}.suffix(500))
            // Remove migrated upload details from persistent activity history.
            if !oldUploads.isEmpty,let data=try? JSONEncoder().encode(logs) {
                try? data.write(to:logFile,options:[.atomic,.completeFileProtection])
            }
        }
        recordLog("App","Opened")
    }
    private func commitAccounts(_ next: PSNAccounts) throws {
        guard !busy, accountsAvailable else { throw WorkerError.invalid("Saved accounts are unavailable or a job is active.") }
        try JSONEncoder().encode(next).write(to:accountsFile,options:[.atomic,.completeFileProtection])
        psnAccounts = next
        accountsError = nil
    }
    func saveAccount(id: UUID?, name: String, accountID: String) throws {
        var next = psnAccounts
        try next.save(id:id,name:name,accountID:accountID)
        try commitAccounts(next)
    }
    func selectAccount(_ id: UUID?) {
        do {
            var next = psnAccounts
            try next.select(id)
            try commitAccounts(next)
        } catch { accountsError = error.localizedDescription }
    }
    func removeAccount(_ id: UUID) {
        do {
            var next = psnAccounts
            next.remove(id)
            try commitAccounts(next)
        } catch { accountsError = error.localizedDescription }
    }
    private var queueAvailable = true
    private func persist() throws { guard queueAvailable else { throw WorkerError.invalid("Queue could not be opened") }; try JSONEncoder().encode(items).write(to:checkpoint,options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication]) }
    private func launch(localImport:Bool=false,localHelperControl:Bool=false,_ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy=true;expiredWork=false
        UIApplication.shared.isIdleTimerDisabled=foreground && keepAwake
        // Local picker imports should not request a continued processing
        // task while the document browser is dismissing.
        if backgroundWork && !localImport {
            workLease.start(onStatus:{[weak self] message in
                self?.recordLog("Background",message)
            },onExpire:{[weak self] systemContinuedTask in
                guard let self,self.busy else{return}
                self.expiredWork=true
                // A continued-task expiration can be a user cancellation in
                // system UI. Never automatically restart that operation.
                if !systemContinuedTask {self.resumeAfterBackground=self.runningOperation}
                self.recordLog("Background","Execution expired. Preserving completed work and known job IDs.")
                self.task?.cancel()
            })
        }
        task=Task { [weak self] in
            guard let self else{return}
            var success=false
            defer {
                self.workLease.finish(success:success)
                UIApplication.shared.isIdleTimerDisabled=false
                self.busy=false;self.task=nil
                self.resumeIfInterrupted()
            }
            do {
                try await work()
                try Task.checkCancellation()
                success=true
            } catch is CancellationError {
                self.status=localImport ? "Import cancelled. Any saves already queued are preserved. Select the remaining files again." : (self.expiredWork ? "Background time ended. Completed saves and known jobs are preserved. Reopen the app to continue." : "Paused. Known jobs can resume.")
                if localImport {self.recordLog("Import",self.status)}
            } catch {
                self.status=localImport ? "Import failed: "+error.localizedDescription : error.localizedDescription
                if localImport {self.recordLog("Import",self.status)}
            }
            if !localImport && !localHelperControl {await self.finishLocalWork()}
        }
    }
    func cancel() {resumeAfterBackground=nil;task?.cancel()}
    private func prepareWorkingFiles(_ batch:[Item])throws {
        // Existing installs used complete protection. Only job data needed
        // by active work is migrated; Keychain and account records stay locked.
        let fm=FileManager.default
        let protection:[FileAttributeKey:Any]=[.protectionKey:FileProtectionType.completeUntilFirstUserAuthentication]
        for item in batch where item.phase != "done" {
            let input=directory.appendingPathComponent(item.localPath)
            try fm.setAttributes(protection,ofItemAtPath:input.deletingLastPathComponent().path)
            if fm.fileExists(atPath:input.path) {try fm.setAttributes(protection,ofItemAtPath:input.path)}
        }
        if fm.fileExists(atPath:checkpoint.path) {try fm.setAttributes(protection,ofItemAtPath:checkpoint.path)}
    }
    func authorize() {
        launch { [self] in
            guard !items.contains(where: { $0.phase != "done" }) else { throw WorkerError.invalid("Finish the existing queue before changing authorization.") }
            status = "Requesting authorization"; authorization = try await api.authorize()
            guard let authorization else { return }; status = "Approve the displayed code in Safari"
            let c = try await api.waitForAuthorization(authorization); try Keychain.save(c,origin:workerOrigin)
            invalidateAccountStatus();credentials=c;self.authorization=nil;status="Authorized"
            await refreshAccountStatus(force:true)
        }
    }
    func reportImportEvent(_ message:String) {
        status=message
        recordLog("Import",message)
    }
    func importTarget(for op:GarlicCore.Operation)throws->String {
        guard !busy,queueAvailable else{throw WorkerError.invalid("Finish active work or check queue availability before importing.")}
        return op == .decrypt ? "" : try psnAccounts.target(manual:account)
    }
    func importFiles(_ urls:[URL],operation op:GarlicCore.Operation,target:String) {
        guard !busy,queueAvailable,!urls.isEmpty else {reportImportEvent("No files imported, finish active work or select files again.");return}
        guard op == .decrypt ? target.isEmpty : AccountID.valid(target) else {
            reportImportEvent("Import target validation failed after file selection. Choose a saved account again.");return
        }
        operation=op
        // Acquire access synchronously in the picker callback and retain
        // it through all asynchronous reads, even if the picker dismisses.
        let scoped=urls.filter{$0.startAccessingSecurityScopedResource()}
        status="Preparing selected files…"
        launch(localImport:true) { [self] in
            defer{scoped.forEach{$0.stopAccessingSecurityScopedResource()}}
            recordLog("Import","Selected \(urls.count) file(s) for "+op.rawValue)
            var added=0
            do {
                for url in urls {
                    try Task.checkCancellation()
                    status="Inspecting "+url.lastPathComponent+" for "+op.rawValue+"…"
                    let work=Task.detached(priority:.utility) {
                        let values=try url.resourceValues(forKeys:[.isRegularFileKey,.fileSizeKey,.isSymbolicLinkKey])
                        guard values.isRegularFile==true,values.isSymbolicLink != true,let size=values.fileSize,size>0,size<=128*1024*1024 else{throw WorkerError.invalid("Choose a nonempty file or ZIP up to 128 MiB. Each worker input must be at most 80 MiB.")}
                        let bytes=try Data(contentsOf:url,options:.mappedIfSafe)
                        let zip=url.pathExtension.lowercased()=="zip" || bytes.starts(with:[80,75,3,4])
                        if op == .encrypt {
                            guard zip else{throw WorkerError.invalid("Encrypt needs a decrypted ZIP or an editable folder. For encrypted images, choose Resign or Decrypt.")}
                            return try SaveOwner.importDecryptedArchives(bytes,limit:WorkerClient.maxInput)
                        }
                        if zip {return try SaveOwner.importEncryptedImages(bytes,limit:WorkerClient.maxInput)}
                        guard bytes.count<=WorkerClient.maxInput else{throw WorkerError.invalid("Each raw save must be at most 80 MiB.")}
                        return [SaveOwner.HandoffEntry(name:url.lastPathComponent,bytes:bytes)]
                    }
                    let entries=try await withTaskCancellationHandler(operation:{try await work.value},onCancel:{work.cancel()})
                    for entry in entries {
                        try Task.checkCancellation()
                        let name=entry.name
                        guard !name.isEmpty,name != ".",name != "..",!name.contains("/"),!name.contains("\\"),name.utf8.count<=255 else{throw WorkerError.invalid("Invalid save filename")}
                        let id=UUID(),folder=directory.appendingPathComponent(id.uuidString,isDirectory:true)
                        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:false,attributes:[.protectionKey:FileProtectionType.completeUntilFirstUserAuthentication])
                        let old=items
                        do {
                            try entry.bytes.write(to:folder.appendingPathComponent(name),options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
                            appendToQueue(Item(id:id,filename:name,localPath:"\(id.uuidString)/\(name)",operation:op,account:target))
                            try persist()
                            added+=1
                        } catch {items=old;try? FileManager.default.removeItem(at:folder);throw error}
                    }
                }
                status="Imported \(added) save(s) for \(op.rawValue). Tap Start / resume queue."
                recordLog("Import",status)
            } catch {
                if added>0 {recordLog("Import","Imported \(added) saves before import stopped.")}
                throw error
            }
        }
    }
    func queueHandoff(_ ids:[UUID], operation next:GarlicCore.Operation, target:String, region:String? = nil, keystone:Data? = nil) {
        guard !busy,queueAvailable else { return }
        launch { [self] in
            guard AccountID.valid(target), !ids.isEmpty else { throw WorkerError.invalid("Choose a valid target account and at least one result.") }
            guard next == .encrypt || next == .resign else { throw WorkerError.invalid("Unsupported result operation.") }
            var added = 0
            for id in Array(Set(ids)).sorted(by:{$0.uuidString < $1.uuidString}) {
                try Task.checkCancellation()
                guard let source = items.first(where:{$0.id==id}),source.phase=="done",
                    (next == .encrypt ? source.operation == .decrypt : source.operation == .encrypt),
                    let url = resultURL(source) else { throw WorkerError.invalid("Selected result is unavailable or incompatible.") }
                status = "Preparing \(source.filename) for \(next.rawValue)"
                // Read the live editable copy, not the private original ZIP.
                let edited = next == .encrypt ? try await publicLibrary.workspaceArchive(id) : nil
                let prepared = try await Task.detached(priority:.utility) { () throws -> SaveOwner.HandoffEntry in
                    let size = try url.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
                    guard size>0,size<=128*1024*1024 else { throw WorkerError.invalid("Result exceeds the inspection limit.") }
                    let data = try edited ?? Data(contentsOf:url,options:.mappedIfSafe)
                    if next == .encrypt {
                        if let region,let keystone {
                            let copy=try SaveOwner.prepareRegion(data,target:region,keystone:keystone,limit:WorkerClient.maxInput)
                            return SaveOwner.HandoffEntry(name:"workspace.zip",bytes:copy)
                        }
                        guard data.count<=WorkerClient.maxInput else { throw WorkerError.invalid("Encryption job input exceeds 80 MiB.") }
                        try SaveOwner.validateEncryptArchive(data)
                        return SaveOwner.HandoffEntry(name:"workspace.zip",bytes:data)
                    }
                    return try SaveOwner.encryptedImage(data,limit:WorkerClient.maxInput)
                }.value
                try Task.checkCancellation()
                if items.contains(where:{
                    $0.sourceResultID==id && $0.operation==next && $0.account==target && $0.targetTitleID==region && $0.phase != "failed" &&
                    (try? Data(contentsOf:directory.appendingPathComponent($0.localPath),options:.mappedIfSafe))==prepared.bytes
                }) {continue}
                let newID=UUID(), folder=directory.appendingPathComponent(newID.uuidString,isDirectory:true)
                try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:false,attributes:[.protectionKey:FileProtectionType.completeUntilFirstUserAuthentication])
                let local=folder.appendingPathComponent(prepared.name)
                do {
                    try prepared.bytes.write(to:local,options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
                    var item=Item(id:newID,filename:source.filename,localPath:"\(newID.uuidString)/\(prepared.name)",operation:next,account:target)
                    item.sourceResultID=id
                    item.targetTitleID=region
                    appendToQueue(item)
                    do { try persist() } catch { items.removeLast(); throw error }
                    added += 1
                } catch { try? FileManager.default.removeItem(at:folder); throw error }
            }
            status = added == 0 ? "Matching jobs already exist. Resume the queue if needed." : "Queued \(added) \(next.rawValue) job(s). Tap Start / resume queue."
        }
    }
    @Published private(set) var workspaceExport:URL?
    @Published private(set) var workspaceStatus=""
    @Published private(set) var exportingWorkspace=false
    var workspaceGroups:[String] {
        Array(Set(items.filter{$0.phase=="done" && $0.operation == .decrypt}.compactMap{decryptedGroup($0)})).sorted()
    }
    private func createWorkspaceExport(_ url:URL)async throws {
        let access=url.startAccessingSecurityScopedResource()
        defer{if access {url.stopAccessingSecurityScopedResource()}}
        let work=Task.detached(priority:.utility){try SaveWorkspace.archive(url,limit:128*1024*1024,single:false)}
        let bytes=try await withTaskCancellationHandler(operation:{try await work.value},onCancel:{work.cancel()})
        try Task.checkCancellation()
        let target=try await publicLibrary.writeWorkspaceExport(bytes,name:url.lastPathComponent)
        workspaceExport=target
        workspaceStatus="ZIP saved in Files → On My iPhone → GarlicTransfer → Exports → "+target.lastPathComponent
        status=workspaceStatus
    }
    private func exportWorkspace(resolve:@escaping @MainActor () async throws ->URL) {
        guard !busy,!publishingFiles else{return}
        workspaceExport=nil;workspaceStatus="Creating workspace ZIP…";exportingWorkspace=true
        launch { [self] in
            defer{exportingWorkspace=false}
            do {
                let url=try await resolve()
                try await createWorkspaceExport(url)
            } catch {
                workspaceStatus=error is CancellationError ? "Workspace export cancelled." : "Workspace export failed: "+error.localizedDescription
                throw error
            }
        }
    }
    func exportGameWorkspace(_ group:String) {
        let ids=items.filter{$0.phase=="done" && $0.operation == .decrypt && decryptedGroup($0)==group}.map(\.id)
        exportWorkspace { [self] in
            try await publicLibrary.gameWorkspace(ids:ids)
        }
    }
    func workspacePickerError(_ error:Error) {
        workspaceStatus=error.localizedDescription
    }
    func importWorkspace(_ url:URL,export:Bool=false,target:String="") {
        if export {exportWorkspace {url};return}
        guard !busy,queueAvailable else{status="Cannot import workspace while work is active or the queue is unavailable.";return}
        guard AccountID.valid(target) else{status="Choose a saved account or enter a valid 16-character hexadecimal Account ID.";return}
        operation = .encrypt
        status="Preparing selected workspace…"
        let access=url.startAccessingSecurityScopedResource()
        launch(localImport:true) { [self] in
            defer{if access {url.stopAccessingSecurityScopedResource()}}
            let roots=try await Task.detached(priority:.utility){try SaveWorkspace.roots(url)}.value
            var count=0
            for root in roots {
                try Task.checkCancellation()
                let bytes=try await Task.detached(priority:.utility){try SaveWorkspace.archive(root)}.value
                let id=UUID(),folder=directory.appendingPathComponent(id.uuidString,isDirectory:true)
                try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:false,attributes:[.protectionKey:FileProtectionType.completeUntilFirstUserAuthentication])
                let local=folder.appendingPathComponent("workspace.zip")
                do {
                    try bytes.write(to:local,options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
                    appendToQueue(Item(id:id,filename:root.lastPathComponent,localPath:"\(id.uuidString)/workspace.zip",operation:.encrypt,account:target))
                    do{try persist()}catch{items.removeLast();throw error}
                    count+=1
                } catch {try? FileManager.default.removeItem(at:folder);throw error}
            }
            status="Queued \(count) save slot(s) from the selected workspace."
        }
    }
    private func waitForSubmissionWindow() async throws {
        let seconds=submissionRetryDate.timeIntervalSinceNow
        guard seconds>0 else{return}
        // Longer server cooldowns remain recorded; don't keep an app task
        // alive indefinitely or retry before the server's requested time.
        guard seconds<=120 else{throw WorkerError.invalid("GarlicSaves rate limit, resume after the server cooldown.")}
        status="GarlicSaves rate limit, waiting \(Int(seconds.rounded(.up))) seconds…"
        try await Task.sleep(for:.seconds(seconds))
        try Task.checkCancellation()
    }
    private func submitQueueItem(_ id:UUID,key:String)async throws->Job {
        guard let i=items.firstIndex(where:{$0.id==id}) else{throw WorkerError.invalid("Queue item unavailable.")}
        if let job=items[i].job {return job}
        guard items[i].phase=="pending" else{throw WorkerError.ambiguousSubmission}
        try await waitForSubmissionWindow()
        try Task.checkCancellation()
        let item=items[i]
        let file=directory.appendingPathComponent(item.localPath)
        let size=try file.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
        guard size>0,size<=WorkerClient.maxInput else{throw WorkerError.invalid("Input must be between 1 byte and 80 MiB.")}
        // Write submission intent before POST; never repeat an unknown POST.
        items[i].phase="submitting"
        do {try persist()} catch {items[i]=item;throw error}
        reportQueueItem(id,"Submitting…")
        do {
            let job=try await api.submit(operation:item.operation,account:item.account,file:file,key:key)
            items[i].job=job;items[i].phase="known"
            try persist()
            reportQueueItem(id,"Accepted")
            return job
        } catch let error as WorkerSubmissionRateLimit {
            submissionRetryDate=Date().addingTimeInterval(error.retryAfter)
            items[i].phase="pending"
            try persist()
            reportQueueItem(id,"Waiting for rate limit")
            throw error
        } catch let error as WorkerError {
            if case .http(let code,_) = error,[400,401,403,413,415,422].contains(code) {
                items[i].phase="pending";try persist()
            }
            throw error
        }
    }
    private func completeQueueItem(_ id:UUID,result:Data,op:GarlicCore.Operation,total:Int)async throws {
        try Task.checkCancellation()
        guard let i=items.firstIndex(where:{$0.id==id}),items[i].job != nil || items[i].phase=="local-interrupted" else{throw WorkerError.invalid("Accepted job unavailable.")}
        let previous=items[i]
        let relative="\(id.uuidString)/result-\(previous.operation.rawValue).zip"
        let outputURL=directory.appendingPathComponent(relative)
        try result.write(to:outputURL,options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
        var completed=previous
        completed.output=relative;completed.phase="done"
        if completed.operation == .decrypt {
            let metadata=await Task.detached(priority:.utility){Self.readOwner(outputURL)}.value
            completed.ownerID=metadata.0;completed.ownerError=metadata.1;completed.ownerChecked=true
        }
        items[i]=completed
        do {try persist()} catch {items[i]=previous;throw error}
        reportQueueItem(id,"Completed")
        let done=currentBatch(op).filter{$0.phase=="done"}.count
        workLease.progress(done:done,total:total,subtitle:"\(op.rawValue.capitalized) queue")
        status="\(op.rawValue.capitalized): \(done) of \(total) completed"
        if UIApplication.shared.isProtectedDataAvailable {await publishResult(completed)}
    }
    private enum QueueEvent:Sendable {
        case submitted(UUID,Job)
        case finished(UUID,Data)
        case submissionFailed(UUID,Error)
        case finishFailed(UUID,Error)
    }
    private var adaptivePolicy=AdaptiveQueuePolicy(mode:.standard)
    private func noteQueueGateway(_ code:Int) {
        if adaptivePolicy.noteGateway(code) {
            recordLog("Queue","Repeated gateway errors, switching to one outstanding job for this batch.")
            status="Server gateway errors, continuing one job at a time."
        }
    }
    private func pollQueueJob(_ id:UUID,job:Job,key:String)async->QueueEvent {
        do {
            let result=try await api.finish(job:job,key:key,onTransientHTTP:{[weak self] code in
                await self?.noteQueueGateway(code)
            },report:{[weak self] message in
                await self?.reportQueueItem(id,message)
            })
            return .finished(id,result)
        } catch {return .finishFailed(id,error)}
    }
    private func runLocalQueue(_ op:GarlicCore.Operation)async throws {
        guard queueAvailable else{throw WorkerError.invalid("Queue unavailable.")}
        let session=try sessionForLocal()
        let batch=currentBatch(op)
        guard !batch.contains(where:{$0.phase != "done" && ($0.job != nil || !["pending","local-interrupted"].contains($0.phase))}) else {
            throw WorkerError.invalid("Resolve remote jobs before processing locally.")
        }
        runningOperation=op;queueMessages=[:]
        defer{runningOperation=nil;queueMessages=[:]}
        try prepareWorkingFiles(batch)
        let total=batch.count
        for item in batch where item.phase != "done" {
            try Task.checkCancellation()
            guard let i=items.firstIndex(where:{$0.id==item.id}) else{throw WorkerError.invalid("Missing queue item.")}
            let previous=items[i]
            items[i].phase="local-interrupted"
            do{try persist()}catch{items[i]=previous;throw error}
            reportQueueItem(item.id,"Processing on local PS5…")
            let file=directory.appendingPathComponent(item.localPath)
            let result=try await session.process(operation:op,account:item.account,file:file,targetTitle:item.targetTitleID)
            try await completeQueueItem(item.id,result:result,op:op,total:total)
        }
        status="Ready"
        recordLog("Queue","Local "+op.rawValue+" batch completed.")
    }
    func runQueue(_ requested:GarlicCore.Operation? = nil) {
        let op=requested ?? operation
        launch { [self] in
            if useLocalWorker {try await runLocalQueue(op);return}
            guard !currentBatch(op).contains(where:{$0.phase=="local-interrupted"}) else{throw WorkerError.invalid("Resume or remove the interrupted local job using the local backend.")}
            guard queueAvailable,let key=credentials?.worker_key else{throw WorkerError.invalid("Authorize GarlicSaves first")}
            runningOperation=op
            queueMessages=[:]
            defer{runningOperation=nil;queueMessages=[:]}
            // Refresh account status before choosing the automatic speed. A
            // failed lookup is not a queue failure; Standard remains available.
            if manualProcessingMode==nil {await refreshAccountStatus()}
            try Task.checkCancellation()
            adaptivePolicy=AdaptiveQueuePolicy(mode:processingMode)
            let batch=currentBatch(op)
            try prepareWorkingFiles(batch)
            let total=batch.count
            // Unconfirmed submissions must not prevent recovery of known IDs.
            // Hold new POSTs until the user resolves the uncertain entry.
            status="\(op.rawValue.capitalized): processing up to \(adaptivePolicy.limit) save(s)…"
            recordLog("Queue","Starting rolling \(op.rawValue) queue with up to \(adaptivePolicy.limit) outstanding jobs.")
            workLease.progress(done:batch.filter{$0.phase=="done"}.count,total:total,subtitle:"\(op.rawValue.capitalized) queue")
            try await withThrowingTaskGroup(of:QueueEvent.self) {group in
                var active=Set<UUID>()
                var submitting:UUID?
                var terminalError:Error?
                while true {
                    try Task.checkCancellation()
                    // Refill each available slot, without waiting for its peer.
                    // Existing job IDs always take precedence over new POSTs.
                    while terminalError==nil {
                        let pending=currentBatch(op).filter{$0.phase != "done"}
                        let known=pending.filter{$0.job != nil && $0.phase != "failed"}
                        let blocked=pending.contains{QueueRecovery.blocksNewSubmissions(phase:$0.phase,hasJob:$0.job != nil) && $0.id != submitting}
                        guard let id=QueueWindow.next(known:known.map(\.id),pending:pending.filter{$0.phase=="pending" && $0.job==nil}.map(\.id),active:active,submitting:submitting,limit:adaptivePolicy.limit,allowNew:!blocked) else{break}
                        if let job=known.first(where:{$0.id==id})?.job {
                            active.insert(id)
                            group.addTask {[self] in await pollQueueJob(id,job:job,key:key)}
                        } else {
                            submitting=id
                            group.addTask {[self] in
                                do {return .submitted(id,try await submitQueueItem(id,key:key))}
                                catch {return .submissionFailed(id,error)}
                            }
                        }
                    }
                    if active.isEmpty && submitting==nil {
                        if let terminalError {throw terminalError}
                        let remaining=pendingQueue(op)
                        if remaining.contains(where:{QueueRecovery.isUnconfirmed(phase:$0.phase,hasJob:$0.job != nil)}) {
                            throw WorkerError.invalid("Accepted jobs recovered. Resolve the unconfirmed submission below: check GarlicSaves, then retry or remove it.")
                        }
                        guard remaining.isEmpty else{throw WorkerError.invalid("Queue contains an unresolved job. Check the dashboard.")}
                        break
                    }
                    guard let event=try await group.next() else{throw WorkerError.invalid("Queue stopped before all accepted jobs completed.")}
                    try Task.checkCancellation()
                    switch event {
                    case .submitted(let id,let job):
                        submitting=nil
                        active.insert(id)
                        group.addTask {[self] in await pollQueueJob(id,job:job,key:key)}
                    case .finished(let id,let result):
                        try await completeQueueItem(id,result:result,op:op,total:total)
                        active.remove(id)
                    case .submissionFailed(let id,let error):
                        submitting=nil
                        if let throttled=error as? WorkerSubmissionRateLimit {
                            let retry=adaptivePolicy.noteRateLimit()
                            recordLog("Queue","Server rate limit, switching to one job for this batch.")
                            if !retry {terminalError=terminalError ?? throttled}
                        } else {
                            // A POST with an unknown outcome must never be repeated.
                            terminalError=terminalError ?? error
                            reportQueueItem(id,"Submission stopped")
                        }
                    case .finishFailed(let id,let error):
                        active.remove(id)
                        terminalError=terminalError ?? error
                        reportQueueItem(id,"Paused, accepted job retained")
                    }
                    // On terminal failure, drain other already-started work,
                    // then surface the error. Never start another submission.
                }
            }
            try Task.checkCancellation()
            recordLog("Queue","\(op.rawValue.capitalized) batch completed, \(total) results. Results copied to Files where supported.")
            status="Ready"
        }
    }
    private var saveLinks:[SaveDependencyGraph.Link] {
        items.compactMap{item in
            item.sourceResultID.map{SaveDependencyGraph.Link(id:item.id,parent:$0)}
        }
    }
    func linkedSaveIDs(_ id:UUID)->Set<UUID> {
        SaveDependencyGraph.descendants(of:id,links:saveLinks)
    }
    var deletableSaveIDs:Set<UUID> {
        Set(downloadedFiles.map(\.id)).union(items.filter{$0.phase=="done"}.map(\.id))
    }
    var canManageSaves:Bool {!busy && !publishingFiles && queueAvailable}
    func canDeleteSave(_ id:UUID)->Bool {
        canManageSaves && deletableSaveIDs.contains(id)
    }
    func deletionDescription(_ id:UUID,original:Bool)->String {
        deletionDescription([id])
    }
    func deletionDescription(_ ids:Set<UUID>)->String {
        let closure=SaveDependencyGraph.closure(of:ids,links:saveLinks)
        let originals=downloadedFiles.filter{closure.contains($0.id)}
        let related=items.filter{closure.contains($0.id)}
        let linked=closure.subtracting(ids)
        var message="Remove \(originals.count) downloaded original(s) and \(related.count) result(s) or queue entries from GarlicTransfer."
        if !linked.isEmpty {message+=" Includes \(linked.count) additional linked result(s) or jobs."}
        if related.contains(where:{$0.phase != "done" && ($0.job != nil || $0.phase=="submitting")}) {
            message+=" Submitted GarlicSaves jobs are not cancelled on the server."
        }
        return message+" Existing copies in Files and saves on the PS5 are kept. This cannot be undone."
    }
    func deleteLocalSave(_ id:UUID,original:Bool) {
        deleteLocalSaves([id])
    }
    func deleteLocalSaves(_ ids:Set<UUID>) {
        guard canManageSaves,!ids.isEmpty,ids.isSubset(of:deletableSaveIDs) else{status="Cannot delete while work is active or the selection is no longer available.";return}
        let fm=FileManager.default
        let closure=SaveDependencyGraph.closure(of:ids,links:saveLinks)
        let removed=items.filter{closure.contains($0.id)}
        let originals=downloadedFiles.filter{closure.contains($0.id)}
        let removeIDs=Set(removed.map(\.id))
        do {
            // Validate the entire batch before changing the checkpoint.
            for file in originals {
                let parts=file.relativePath.split(separator:"/")
                guard parts.count==3,parts[0]=="Downloads",UUID(uuidString:String(parts[1])) != nil,parts[2]==Substring(file.id.uuidString) else{throw WorkerError.invalid("Invalid original save path")}
            }
            for item in removed {
                let prefix=item.id.uuidString+"/"
                guard item.localPath.hasPrefix(prefix),
                      item.output.map({$0.hasPrefix(prefix)}) ?? true,
                      !item.localPath.split(separator:"/").contains(".."),
                      !(item.output?.split(separator:"/").contains("..") ?? false) else{throw WorkerError.invalid("Invalid linked save path")}
            }
            let previous=items
            items.removeAll{removeIDs.contains($0.id)}
            do {try persist()} catch {items=previous;throw error}
            lastUploadSelection.subtract(removeIDs)
            var failures=0,deletedOriginals=Set<UUID>()
            for item in removed {
                let folder=directory.appendingPathComponent(item.id.uuidString,isDirectory:true)
                if fm.fileExists(atPath:folder.path) {
                    do {try fm.removeItem(at:folder)} catch {failures+=1}
                }
            }
            for file in originals {
                do {
                    let url=downloadedURL(file)
                    if fm.fileExists(atPath:url.path){try fm.removeItem(at:url)}
                    deletedOriginals.insert(file.id)
                } catch {failures+=1}
            }
            downloadedFiles.removeAll{deletedOriginals.contains($0.id)}
            let count=removed.count+deletedOriginals.count
            status=failures==0 ? "Deleted \(count) local save(s) or queue entries. Copies in Files and on PS5 were kept." : "Removed \(count) local entries, but \(failures) private file cleanup(s) failed. Copies in Files and on PS5 were kept."
        } catch {status="Delete failed: "+error.localizedDescription}
    }
    func resultURL(_ item: Item) -> URL? { item.output.map { directory.appendingPathComponent($0) } }
    func inspectOwner(_ id: UUID) {
        guard !busy, let index = items.firstIndex(where: { $0.id == id }), items[index].operation == .decrypt,
            items[index].phase == "done", let url = resultURL(items[index]) else { return }
        launch { [self] in
            let result = await Task.detached(priority:.utility) {
                Self.readOwner(url)
            }.value
            guard let i = items.firstIndex(where: { $0.id == id }) else { return }
            items[i].ownerID = result.0; items[i].ownerError = result.1; items[i].ownerChecked = true
            try persist()
            status = result.0 == nil ? "Account ID unavailable in this decrypted result." : "Account ID found."
        }
    }
    nonisolated private static func readOwner(_ url: URL) -> (String?,String?) {
        do {
            let size = try url.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
            guard size > 0,size <= 128*1024*1024 else { return (nil,"Result exceeds the metadata inspection limit.") }
            let owner = try SaveOwner.fromZIP(Data(contentsOf:url,options:.mappedIfSafe))
            return (owner, owner == nil ? "No sce_sys/param.sfo found." : nil)
        } catch { return (nil,error.localizedDescription) }
    }
    func pairConsole() {
        guard !busy,!searching,let selected=selectedConsole,let key=transferKey else {return}
        launch { [self] in
            pairing=true
            defer {pairing=false}
            pairingStatus="Opening pairing listener…"
            do {
                let result=try await NativePairing.pair(console:selected,api:try transferAPI(),key:key) { [weak self] message in
                    await MainActor.run { self?.pairingStatus=message }
                }
                try ConsoleApprovalStore.save(result,host:selected.info.hostID)
                UserDefaults.standard.set(selected.info.hostID.lowercased(),forKey:"lastPS5HostID")
                UserDefaults.standard.set(selected.info.hostID.lowercased(),forKey:"lastPairedPS5HostID")
                nextProbe=Date().addingTimeInterval(15)
                pairingStatus="Console approval saved in Keychain. Pairing capture complete."
                console="\(selected.info.name) · Paired"
                status=pairingStatus
            } catch {
                pairingStatus=error is CancellationError ? "Pairing cancelled." : error.localizedDescription
                throw error
            }
        }
    }
    func selectConsole(_ result: LocatedConsole) {
        guard !ConsoleInfo.isTransferSource(hostID:result.info.hostID,name:result.info.name) else {
            console="That device is a GarlicTransfer source, not a PS5."
            return
        }
        selectedConsole = result
        consoleIP = result.ip
        console = "\(result.info.name) · \(ConsoleApprovalStore.exists(result.info.hostID) ? "Paired" : "Discovered, not paired")"
        pairingStatus=""
        UserDefaults.standard.set(result.ip, forKey:"lastPS5IPv4")
        UserDefaults.standard.set(result.info.hostID.lowercased(),forKey:"lastPS5HostID")
        if ConsoleApprovalStore.exists(result.info.hostID) {
            UserDefaults.standard.set(result.info.hostID.lowercased(),forKey:"lastPairedPS5HostID")
        }
        nextProbe=Date().addingTimeInterval(15)
    }
    func discover(manual: Bool = false, automatic: Bool = false) {
        guard !searching,!pairing,!busy,!(automatic && uploadReviewActive) else { return }
        let manualIP = manual ? consoleIP.trimmingCharacters(in:.whitespacesAndNewlines) : nil
        let cached = UserDefaults.standard.string(forKey:"lastPS5IPv4") ?? selectedConsole?.ip
        let preferred = preferredHost ?? selectedConsole?.info.hostID.lowercased()
        let previous = selectedConsole
        let fullScan = !automatic || Date().timeIntervalSince(lastFullScan)>=20
        let gen=UUID()
        probeGeneration=gen
        searching=true
        if !automatic {
            selectedConsole=nil
            located=[]
            console=manual ? "Checking PS5 address…" : "Searching local Wi-Fi…"
        } else if previous==nil {
            console="Reconnecting to PS5…"
        }
        Task {
            defer {
                if probeGeneration==gen {
                    searching=false
                    nextProbe=Date().addingTimeInterval(selectedConsole == nil ? 5 : 15)
                }
            }
            do {
                let results=try await Task.detached(priority:.utility) { () throws -> [LocatedConsole] in
                    if let manualIP { return try LANDiscovery.scan(manualIP:manualIP,cachedIP:nil) }
                    if let cached, let fast=try? LANDiscovery.scan(manualIP:cached,cachedIP:nil,responseWindow:2.5), !fast.isEmpty {
                        if let preferred {
                            if fast.contains(where:{$0.info.hostID.lowercased()==preferred}) { return fast }
                        } else if fast.contains(where:{ConsoleApprovalStore.exists($0.info.hostID)}) { return fast }
                        else if !automatic { return fast }
                    }
                    guard fullScan else { return [] }
                    return try LANDiscovery.scan(manualIP:nil,cachedIP:cached)
                }.value
                guard probeGeneration==gen else {return}
                if fullScan { lastFullScan=Date() }
                located=results
                if let preferred, !manual {
                    let matches=results.filter{$0.info.hostID.lowercased()==preferred}
                    if matches.count==1,let match=matches.first {
                        if previous?.ip==match.ip && automatic {
                            selectedConsole=match
                            console="\(match.info.name) · \(ConsoleApprovalStore.exists(match.info.hostID) ? "Paired" : "Discovered, not paired")"
                        } else { selectConsole(match) }
                    } else {
                        selectedConsole=nil
                        console=results.isEmpty ? "Saved PS5 offline. \(autoReconnect ? "Retrying automatically…" : "Tap Locate PS5 to retry.")" : "Saved PS5 not found. Select a console manually."
                    }
                } else if !manual,results.filter({ConsoleApprovalStore.exists($0.info.hostID)}).count==1,
                          let paired=results.first(where:{ConsoleApprovalStore.exists($0.info.hostID)}) {
                    selectConsole(paired)
                } else if results.count==1,let result=results.first {
                    selectConsole(result)
                } else if results.isEmpty {
                    selectedConsole=nil
                    console=manual ? "No physical PS5 found at that address. Check the console's network settings." : "No PS5 found. \(autoReconnect ? "Retrying automatically…" : "Check Wi-Fi and try again.")"
                } else {
                    selectedConsole=nil
                    console="\(results.count) consoles found. Select your PS5."
                }
            } catch {
                guard probeGeneration==gen else {return}
                selectedConsole=nil
                console=error.localizedDescription
            }
        }
    }

}
@main struct GarlicTransferApp: App {
    @StateObject private var model = Model()
    var body: some Scene {
        WindowGroup { ContentView(model:model).preferredColorScheme(model.appearanceMode.preferredScheme).environment(\.locale,model.uiLocale) }
    }
}
private enum MobileTab: Hashable { case home, saves, activity, settings }
@MainActor private struct ContentView: View {
    @AppStorage("privacyMode") private var privacyMode=false
    @ObservedObject var model: Model
    @StateObject private var updates=UpdateMonitor()
    @State private var tab: MobileTab = .home
    private enum SettingsPage:Hashable {case updates,garlicSaves,localWorker,accounts,appearance,network,language,background,files,experimental,about}
    @State private var settingsPath:[SettingsPage]=[]
    @State private var showManual = false
    @State private var accountEditor: AccountDraft?
    @State private var deleteAccount: SavedPSNAccount?
    @State private var handoff: HandoffDraft?
    @State private var showDownload=false
    @State private var showRegion=false
    @State private var showUpload=false
    private enum ImportMode {case files,workspace,export}
    private struct ImportRequest:Identifiable {
        let id=UUID()
        let mode:ImportMode
        let operation:GarlicCore.Operation
        let target:String
    }
    // The request is independent of the presentation binding. iOS clears
    // isPresented before delivering the selected URLs.
    @State private var importRequest:ImportRequest?
    @State private var importing=false
    @State private var filePickRequest:ImportRequest?
    @State private var localPickRequest:ImportRequest?
    @State private var importAlert:String?
    @FocusState private var accountFocused:Bool
    private struct SaveDeletionRequest {
        let ids:Set<UUID>
        let groupTitle:String?
        let scope:String?
    }
    @State private var saveDeletion:SaveDeletionRequest?
    @State private var queueRemovalIDs:Set<UUID>=[]
    @State private var retryQueueID:UUID?
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    private var accent:Color {
        if usesEBT && model.customAccentHex == nil {return EBTColors(scheme:colorScheme).accent}
        return model.effectiveAccent
    }
    private var matchingSkin:LocalSkin? {
        guard let skin=model.activeSkin,skin.scheme==colorScheme else{return nil}
        return skin
    }
    private var surface:Color {
        if usesEBT && colorScheme == .light {return EBTColors(scheme:colorScheme).panelTop}
        return matchingSkin?.card ?? model.theme.surface(for:colorScheme)
    }
    private var background:Color {
        if usesEBT {return EBTColors(scheme:colorScheme).base}
        return matchingSkin?.background ?? model.theme.background(for:colorScheme)
    }
    private var usesCustomSurfaces:Bool {
        if usesEBT {return colorScheme == .light}
        return model.activeSkin != nil || model.theme == .neon
    }
    private var skinListBackground:Color? {usesCustomSurfaces ? background : nil}
    // Layout selection is independent of the current appearance.
    private var usesEBT:Bool {model.activeSkin?.definition.usesNativeEBTLayout == true}
    private var progress:(done:Int,total:Int) {model.batchProgress(model.runningOperation ?? model.operation)}
    var body: some View {
        TabView(selection:$tab) {
            NavigationStack { home }.tabItem { Label("Home",systemImage:"house") }.tag(MobileTab.home)
            NavigationStack { saves }.tabItem { Label("Saves",systemImage:"folder") }.tag(MobileTab.saves)
            NavigationStack { activity }.tabItem { Label("Activity",systemImage:"list.bullet.rectangle") }.tag(MobileTab.activity)
            NavigationStack(path:$settingsPath) {
                settings.navigationDestination(for:SettingsPage.self){page in settingsDestination(page)}
            }.tabItem { Label("Settings",systemImage:"gearshape") }.badge(updates.updateAvailable ? 1 : 0).tag(MobileTab.settings)
        }
        .tint(accent)
        .onChange(of:tab){_,value in if value == .settings {Task{await model.refreshAccountStatus()}}}
        .environment(\.font,usesEBT ? Font.custom("Rajdhani-Regular",size:17,relativeTo:.body) : nil)
        .onChange(of:scenePhase,initial:true) { _, phase in
            model.setForeground(phase == .active)
            if phase == .active {
                model.publishExistingFiles()
                updates.checkOnStartup()
            }
        }
        .sheet(item:$accountEditor) { draft in AccountEditorView(draft:draft,model:model) }
        .sheet(item:$handoff) { draft in HandoffView(draft:draft,model:model) { ids,target in model.operation=draft.operation; model.queueHandoff(ids,operation:draft.operation,target:target); tab = .activity } }
        .sheet(isPresented:$showDownload) { DownloadView(model:model,onSaves:{showDownload=false;model.operation = .decrypt;tab = .saves}) }
        .sheet(isPresented:$showRegion) {RegionView(model:model,onQueued:{showRegion=false;model.operation = .encrypt;tab = .activity})}
        .sheet(isPresented:$showUpload) {UploadReviewView(model:model)}
        .sheet(item:$filePickRequest) {request in
            SaveDocumentPicker(folders:false,onPick:{urls in
                model.reportImportEvent("File picker returned \(urls.count) item(s). Preparing…")
                model.importFiles(urls,operation:request.operation,target:request.target)
                filePickRequest=nil
            },onCancel:{
                filePickRequest=nil
                model.reportImportEvent("File selection cancelled.")
            })
        }
        .sheet(item:$localPickRequest) {request in
            LocalSaveZIPPicker(operation:request.operation,onPick:{urls in
                model.reportImportEvent("Selected \(urls.count) local ZIP(s). Preparing…")
                model.importFiles(urls,operation:request.operation,target:request.target)
                localPickRequest=nil
            },onCancel:{localPickRequest=nil})
        }
        .fileImporter(isPresented:$importing,
                      allowedContentTypes:[.folder],
                      allowsMultipleSelection:false,
                      onCompletion:{ result in
            finishImport(result)
        },onCancellation:{
            importRequest=nil
            model.reportImportEvent("File selection cancelled.")
        })
        .alert(LocalizedStringKey(retryQueueID == nil ? "Remove from queue?" : "Retry unconfirmed submission?"),isPresented:Binding(get:{!queueRemovalIDs.isEmpty || retryQueueID != nil},set:{if !$0 {queueRemovalIDs=[];retryQueueID=nil}})) {
            if let id=retryQueueID {
                Button("Retry anyway",role:.destructive) {model.retryUnconfirmed(id);retryQueueID=nil}
            } else {
                Button("Remove",role:.destructive) {model.removeQueueItems(queueRemovalIDs);queueRemovalIDs=[]}
            }
            Button("Cancel",role:.cancel){queueRemovalIDs=[];retryQueueID=nil}
        } message:{
            Text(model.localized(retryQueueID == nil ? model.queueRemovalDescription(queueRemovalIDs) : "Check the GarlicSaves dashboard first. If the earlier upload was accepted, retrying may create a duplicate job and use another request. The original file will be retained."))
        }
        .alert("Cannot import yet",isPresented:Binding(get:{importAlert != nil},set:{if !$0 {importAlert=nil}})) {
            Button("OK",role:.cancel){
                importAlert=nil
                if model.operation != .decrypt && model.psnAccounts.selected==nil {accountFocused=true}
            }
        } message: {Text(model.localized(privacyMode ? "Import could not be completed. Turn off Privacy Mode to view details." : importAlert ?? ""))}
    }
    private func openImport(_ mode:ImportMode) {
        guard !importing,filePickRequest==nil,localPickRequest==nil else{return}
        let op:GarlicCore.Operation=mode == .workspace ? .encrypt : model.operation
        do {
            let target:String
            if mode == .export {
                guard !model.busy,!model.publishingFiles else{throw WorkerError.invalid("Finish active work before exporting.")}
                target=""
            } else {
                target=try model.importTarget(for:op)
            }
            accountFocused=false
            let request=ImportRequest(mode:mode,operation:op,target:target)
            model.reportImportEvent("Choose "+(mode == .files ? "save files" : "a folder")+" for "+(mode == .export ? "export" : op.rawValue)+".")
            if mode == .files {filePickRequest=request}
            else {importRequest=request;importing=true}
        } catch {
            model.reportImportEvent(error.localizedDescription)
            importAlert=error.localizedDescription
        }
    }
    private func openLocalZIPs() {
        guard !importing,filePickRequest==nil,localPickRequest==nil else{return}
        do {
            let op=model.operation
            let target=try model.importTarget(for:op)
            accountFocused=false
            localPickRequest=ImportRequest(mode:.files,operation:op,target:target)
        } catch {
            model.reportImportEvent(error.localizedDescription)
            importAlert=error.localizedDescription
        }
    }
    private func finishImport(_ result:Result<[URL],Error>) {
        let request=importRequest
        importRequest=nil
        importing=false
        switch result {
        case .failure(let error):
            model.reportImportEvent("File selection failed: "+error.localizedDescription)
            if request?.mode == .export {model.workspacePickerError(error)}
        case .success(let urls):
            guard let request else {
                model.reportImportEvent("File picker returned files without an import request. Tap Import files again.")
                return
            }
            guard !urls.isEmpty else {
                model.reportImportEvent("No files selected. Tap Import files again.")
                return
            }
            model.reportImportEvent("File picker returned \(urls.count) item(s). Preparing…")
            if request.mode == .files {
                tab = .saves
                model.importFiles(urls,operation:request.operation,target:request.target)
            } else if let url=urls.first {
                model.importWorkspace(url,export:request.mode == .export,target:request.target)
            }
        }
    }
    private func panel<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment:.leading,spacing:12,content:content)
            .padding(16).frame(maxWidth:.infinity,alignment:.leading)
            .modifier(EBTCardStyle(enabled:usesEBT,fallback:surface))
    }
    private var home: some View {
        ScrollView {
            VStack(alignment:.leading,spacing:18) {
                if usesEBT {
                    EBTBrand(logo:model.activeSkin?.mascot)
                    EBTSectionTitle(kicker:"01 / NETWORK",title:"PS5 Console Connection",symbol:"antenna.radiowaves.left.and.right")
                } else {
                    HStack(spacing:12) {
                        if let data=model.activeSkin?.mascot,let image=UIImage(data:data) {
                            Image(uiImage:image).resizable().scaledToFit().frame(width:60,height:60).accessibilityHidden(true)
                        }
                        VStack(alignment:.leading,spacing:3) {
                            Text("GarlicTransfer").font(.largeTitle.bold())
                        }
                    }
                }
                panel {
                    if usesEBT { EBTRadar(searching:model.searching,connected:model.selectedConsole != nil) }
                    HStack(alignment:.top,spacing:12) {
                        Image(systemName:"gamecontroller.fill").font(.system(size:30)).foregroundStyle(accent)
                        VStack(alignment:.leading,spacing:5) {
                            Text(model.selectedConsole.map{ConsoleInfo.privacyDisplayName($0.info.name,enabled:privacyMode)} ?? model.localized("Find your PS5")).font(.headline)
                            Text(model.localized(privacyMode ? (model.selectedConsole == nil ? "Not connected" : "Console selected") : model.console)).font(.caption).foregroundStyle(model.selectedConsole == nil ? Color.secondary : Color.green)
                            if let selected = model.selectedConsole {
                                Text((privacyMode ? "" : selected.ip+" • ")+model.localized("Firmware \(JBFirmware(selected.info.firmware)?.description ?? model.localized("Unknown"))")).font(.caption2).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        if model.searching { ProgressView() } else { Image(systemName:"wifi").foregroundStyle(accent) }
                    }
                    Button { model.discover() } label: {
                        Label(LocalizedStringKey(model.searching ? "Searching…" : "Locate PS5"),systemImage:"magnifyingglass").frame(maxWidth:.infinity)
                    }.buttonStyle(.borderedProminent).disabled(model.searching || model.pairing)
                    DisclosureGroup("Enter IP manually",isExpanded:$showManual) {
                        PrivacyTextField("192.168.x.x",text:$model.consoleIP).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                        Button("Check address") { model.discover(manual:true) }.disabled(model.searching || model.pairing)
                    }.font(.subheadline)
                    if !model.located.isEmpty && (model.located.count > 1 || model.selectedConsole == nil) {
                        ForEach(model.located) { result in
                            Button {
                                model.selectConsole(result)
                            } label: {
                                HStack {
                                    Text(ConsoleInfo.privacyDisplayName(result.info.name,enabled:privacyMode)); Spacer()
                                    Text((privacyMode ? model.localized("Hidden in Privacy mode") : result.ip)).font(.caption)
                                    if model.selectedConsole?.id == result.id { Image(systemName:"checkmark.circle.fill") }
                                }
                            }.disabled(model.pairing)
                        }
                    }
                    if usesEBT {
                        Divider().overlay(accent.opacity(0.35))
                        EBTSectionTitle(kicker:"CONSOLE SECURITY",title:"Pairing Status",symbol:"shield.checkered")
                    }
                    if model.selectedConsole != nil {
                        Button { model.pairConsole() } label: {
                            Label(LocalizedStringKey(model.pairing ? "Pairing…" : "Pair PS5"),systemImage:"link").frame(maxWidth:.infinity)
                        }.buttonStyle(.bordered).disabled(model.busy || model.searching || !model.backendReady)
                    }
                    if !model.pairingStatus.isEmpty { Text(model.localized(privacyMode ? "Hidden in Privacy mode" : model.pairingStatus)).font(.caption).textSelection(.enabled) }
                    if model.pairing { Button("Cancel pairing",role:.cancel) {model.cancel()} }
                    Divider()
                    HStack {
                        Image(systemName:model.backendReady ? "checkmark.shield.fill" : "exclamationmark.circle")
                            .foregroundStyle(model.backendReady ? Color.green : Color.orange)
                        Text(model.localized(model.useLocalWorker ? (model.backendReady ? "Local JB Worker selected" : "Select a JB PS5") : (model.credentials == nil ? "GarlicSaves not authorized" : "GarlicSaves authorized"))).font(.subheadline)
                        Spacer()
                        if !model.backendReady { Button("Configure") { openSettings(.garlicSaves) } }
                    }
                }
                if usesEBT { EBTSectionTitle(kicker:"02 / QUICK ACCESS",title:"Quick Actions",symbol:"bolt.fill") }
                LazyVGrid(columns:[GridItem(.flexible()),GridItem(.flexible())],spacing:12) {
                    tile("Download Saves",symbol:"arrow.down.to.line",detail:"Transfer saves from your PS5",enabled:model.canDownload) {showDownload=true}
                    tile("Upload Saves",symbol:"arrow.up.to.line",detail:"Transfer saves to your PS5",enabled:model.canDownload) {showUpload=true}
                    tile("Decrypt",symbol:"lock.open",detail:"Import save",enabled:!model.busy) { choose(.decrypt) }
                    tile("Encrypt",symbol:"lock",detail:"Import decrypted ZIP",enabled:!model.busy) { choose(.encrypt) }
                    tile("Resign",symbol:"person.crop.circle.badge.checkmark",detail:"Change save owner",enabled:!model.busy) { choose(.resign) }
                    tile("ReRegion",symbol:"globe",detail:"Prepare a region copy",enabled:!model.busy) {showRegion=true}
                }
                if usesEBT {
                    Button { tab = .saves } label: { EBTLibraryAction() }.buttonStyle(.plain)
                }
                panel {
                    HStack {
                        if usesEBT { EBTSectionTitle(kicker:"ACTIVITY / DIAGNOSTICS",title:"Transfer Activity",symbol:"clock") }
                        else { Text("Recent activity").font(.headline) }
                        Spacer()
                        Button("View all") { tab = .activity }.font(.caption)
                    }
                    Text(model.localized(privacyMode ? (model.busy ? "Work in progress" : "See Activity for progress") : model.status)).font(.subheadline)
                    if progress.total>0 {
                        ProgressView(value:Double(progress.done),total:Double(progress.total)).tint(.green)
                        Text("\(progress.done) of \(progress.total) in current batch").font(.caption).foregroundStyle(.secondary)
                    }
                }
                if usesEBT { EBTGuide() }
                Text("Original downloads are preserved on your iPhone. PS5 uploads are experimental and may overwrite saves.")
                    .font(.caption).foregroundStyle(.secondary)
            }.padding(16)
        }
        .background { if usesEBT { EBTBackdrop().ignoresSafeArea() } else { background.ignoresSafeArea() } }
        .toolbar(.hidden,for:.navigationBar)

    }
    private func tile(_ title:String,symbol:String,detail:String,enabled:Bool,action:@escaping () -> Void) -> some View {
        Button(action:action) {
            VStack(spacing:8) {
                Image(systemName:symbol).font(.system(size:26)).foregroundStyle(enabled ? accent : Color.gray)
                Text(LocalizedStringKey(title)).font(.subheadline.bold()).foregroundStyle(.primary)
                Text(LocalizedStringKey(detail)).font(.caption2).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }.padding(.vertical,18).padding(.horizontal,8).frame(maxWidth:.infinity,minHeight:114)
                .modifier(EBTCardStyle(enabled:usesEBT,fallback:surface,quickAction:true))
        }.buttonStyle(.plain).disabled(!enabled)
    }
    private func choose(_ operation: GarlicCore.Operation) {
        guard !model.busy else { return }
        model.operation = operation
        tab = .saves
    }
    @State private var saveGameSearch=""
    @AppStorage("downloadGameCovers") private var downloadGameCovers=true
    @AppStorage("expandedSaveGameGroups") private var expandedSaveGameGroups=""
    private var expandedGameKeys:Set<String> {Set(expandedSaveGameGroups.split(separator:"|").map(String.init))}
    private func setExpandedGameKeys(_ keys:Set<String>) {expandedSaveGameGroups=keys.sorted().joined(separator:"|")}
    private func groupExpansion(_ key:String)->Binding<Bool> {
        Binding(get:{expandedGameKeys.contains(key)},set:{expanded in
            var keys=expandedGameKeys
            if expanded {keys.insert(key)} else {keys.remove(key)}
            setExpandedGameKeys(keys)
        })
    }
    private func groupControls(_ keys:[String])->some View {
        HStack {
            Button("Expand All"){setExpandedGameKeys(expandedGameKeys.union(keys))}.buttonStyle(.borderless)
            Spacer()
            Button("Collapse All"){setExpandedGameKeys(expandedGameKeys.subtracting(keys))}.buttonStyle(.borderless)
        }.font(.subheadline)
    }
    private func groupTitle(_ id:String)->String {
        if id=="imported" {return "Imported saves"}
        return GameTitles.name(id)
    }
    private func gameGroupLabel(_ title:String,id:String,count:Int)->some View {
        HStack(spacing:12) {
            GameCoverThumbnail(titleID:id,accent:accent,enabled:downloadGameCovers)
            VStack(alignment:.leading,spacing:3) {
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                (Text(verbatim:id=="imported" ? "" : id+" · ")+(count==1 ? Text("\(count) save") : Text("\(count) saves")))
                    .font(.caption).foregroundStyle(.secondary)
            }
        }.padding(.vertical,3)
    }
    private func localDate(_ url:URL?)->Date? {
        guard let url else{return nil}
        return try? url.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate
    }
    private func originalGameGroups(search:String)->[SaveGameGroup<DownloadedFile>] {
        SaveGameGrouping.groups(model.downloadedFiles,key:{SaveGameGrouping.titleID($0.title) ?? "imported"},
            title:groupTitle,date:{localDate(model.downloadedURL($0))},search:search,
            values:{[$0.name,$0.displayOwner,$0.title]})
    }
    private var downloadedGameSection:some View {
        Section("Downloaded PS5 Originals") {
            Button("Queue all (\(model.queueableDownloads.count))") {model.queueAllDownloads()}.disabled(model.busy || model.queueableDownloads.isEmpty)
            let groups=originalGameGroups(search:saveGameSearch)
            if groups.isEmpty {Text("No matching downloaded saves.").font(.caption).foregroundStyle(.secondary)}
            else {groupControls(groups.map{"original:"+$0.id})}
            ForEach(groups){group in
                DisclosureGroup(isExpanded:groupExpansion("original:"+group.id)) {
                    ForEach(group.entries){file in originalSaveRow(file)}
                } label:{
                    gameGroupLabel(group.title,id:group.id,count:group.entries.count)
                        .frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                        .contextMenu {
                            Button(role:.destructive) {
                                let ids=Set(originalGameGroups(search:"").first(where:{$0.id==group.id})?.entries.map(\.id) ?? [])
                                requestGroupDeletion(ids,title:group.title,scope:"Downloaded PS5 originals")
                            } label:{Label("Delete all saves in this group",systemImage:"trash")}
                            .disabled(!model.canManageSaves)
                        }
                }
            }
        }
    }
    private func requestGroupDeletion(_ ids:Set<UUID>,title:String,scope:String) {
        guard model.canManageSaves,!ids.isEmpty,ids.isSubset(of:model.deletableSaveIDs) else{return}
        saveDeletion=SaveDeletionRequest(ids:ids,groupTitle:title,scope:scope)
    }
    private func originalSaveRow(_ file:DownloadedFile)->some View {
    VStack(alignment:.leading,spacing:5) {
        Text(file.gameName).font(.headline)
        Text(privacyMode ? file.title : "\(file.title) · \(file.displayOwner)").font(.caption).foregroundStyle(.secondary)
        Text(file.name).font(.subheadline)
        Text("\(Double(file.size)/1048576,format:.number.precision(.fractionLength(1))) MiB").font(.caption).foregroundStyle(.secondary)
        if let date=try? model.downloadedURL(file).resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate {
            Text(model.localized("Local file date")+": "+date.formatted(date:.abbreviated,time:.shortened)).font(.caption2).foregroundStyle(.secondary)
        }
        Button("Queue for decryption") {model.queueDownloaded(file)}.buttonStyle(.borderless).disabled(model.busy || file.size==0 || file.size>UInt64(WorkerClient.maxInput))
        ShareLink(item:model.downloadedURL(file)) {Label("Export original",systemImage:"square.and.arrow.up")}.buttonStyle(.borderless)
        Button(role:.destructive){saveDeletion=SaveDeletionRequest(ids:[file.id],groupTitle:nil,scope:nil)} label:{Label("Delete local save",systemImage:"trash")}.buttonStyle(.borderless).disabled(!model.canDeleteSave(file.id))
        let linked=model.linkedSaveIDs(file.id).count
        if linked>0 {Text("Includes \(linked) linked result(s) if deleted.").font(.caption).foregroundStyle(.secondary)}
    }
    }
    private func resultGameGroups(search:String)->[SaveGameGroup<Item>] {
        let originals=Dictionary(model.downloadedFiles.map{($0.id,$0.title)},uniquingKeysWith:{first,_ in first})
        let items=Dictionary(model.items.map{($0.id,$0)},uniquingKeysWith:{first,_ in first})
        let completed=model.items.filter{$0.phase=="done" && $0.operation==model.operation}
        return SaveGameGrouping.groups(completed,key:{item in
            SaveGameGrouping.resolve(item.id,target:{items[$0]?.targetTitleID},parent:{items[$0]?.sourceResultID},original:{originals[$0]}) ?? "imported"
        },title:groupTitle,date:{localDate(model.resultURL($0))},search:search,values:{[$0.filename,$0.ownerID ?? ""]})
    }
    @ViewBuilder private var completedGameGroups:some View {
        let groups=resultGameGroups(search:saveGameSearch)
        let scope=model.operation.rawValue.capitalized+" results"
        let prefix="result:"+model.operation.rawValue+":"
        if groups.isEmpty && !saveGameSearch.isEmpty {
            Text("No matching completed saves.").font(.caption).foregroundStyle(.secondary)
        }
        if !groups.isEmpty {groupControls(groups.map{prefix+$0.id})}
        ForEach(groups){group in
            DisclosureGroup(isExpanded:groupExpansion(prefix+group.id)) {
                ForEach(group.entries){item in completedSaveRow(item)}
            } label:{
                gameGroupLabel(group.title,id:group.id,count:group.entries.count)
                    .frame(maxWidth:.infinity,alignment:.leading).contentShape(Rectangle())
                    .contextMenu {
                        Button(role:.destructive) {
                            let ids=Set(resultGameGroups(search:"").first(where:{$0.id==group.id})?.entries.map(\.id) ?? [])
                            requestGroupDeletion(ids,title:group.title,scope:scope)
                        } label:{Label("Delete all saves in this group",systemImage:"trash")}
                        .disabled(!model.canManageSaves)
                    }
            }
        }
    }
    private func completedSaveRow(_ item:Item)->some View {
    VStack(alignment:.leading,spacing:5) {
        Text(item.filename)
        if let url = model.resultURL(item) { ShareLink(item:url) { Label("Export ZIP",systemImage:"square.and.arrow.up") } }
        if item.operation == .decrypt && item.phase == "done" { ownerDetails(item) }
        if item.phase == "done" {
            Button(role:.destructive){saveDeletion=SaveDeletionRequest(ids:[item.id],groupTitle:nil,scope:nil)} label:{Label("Delete local save",systemImage:"trash")}.buttonStyle(.borderless).disabled(!model.canDeleteSave(item.id))
            let linked=model.linkedSaveIDs(item.id).count
            if linked>0 {Text("Includes \(linked) linked result(s) if deleted.").font(.caption).foregroundStyle(.secondary)}
            if item.operation != .decrypt {Button("Upload to PS5") {showUpload=true}.buttonStyle(.borderless).disabled(!model.canDownload)}
            if item.operation == .decrypt {
                Button("Encrypt this result") { handoff = HandoffDraft(operation:.encrypt,initial:item.id) }.buttonStyle(.borderless).disabled(model.busy)
            } else if item.operation == .encrypt {
                Button("Resign this result") { handoff = HandoffDraft(operation:.resign,initial:item.id) }.buttonStyle(.borderless).disabled(model.busy)
            }
        }
    }
    }
    private var saves: some View {
        List {
            Group {
            Section("Save operations") {
                Picker("Operation",selection:$model.operation) {
                    ForEach(GarlicCore.Operation.allCases,id:\.self) { Text(LocalizedStringKey($0.rawValue.capitalized)).tag($0) }
                }.pickerStyle(.segmented).disabled(model.busy)
                if model.operation != .decrypt {
                    Picker("Target account",selection:Binding<UUID?>(get:{ model.psnAccounts.selectedID },set:{ model.selectAccount($0) })) {
                        Text("Enter manually").tag(nil as UUID?)
                        ForEach(model.psnAccounts.accounts) { account in
                            Text(model.privacyAccountName(account,enabled:privacyMode)).tag(Optional(account.id))
                        }
                    }.disabled(model.busy)
                    if let saved = model.psnAccounts.selected {
                        Text((privacyMode ? model.localized("Hidden in Privacy mode") : saved.accountID)).font(.system(.caption,design:.monospaced)).textSelection(.enabled)
                    } else {
                        PrivacyTextField("16-character Account ID",text:limitedAccountIDBinding($model.account)).textInputAutocapitalization(.never).autocorrectionDisabled().focused($accountFocused).disabled(model.busy)
                        if let reverse = AccountID.reversed(model.account.trimmingCharacters(in:.whitespacesAndNewlines)) {
                            Text((privacyMode ? model.localized("Hidden in Privacy mode") : model.localized("Byte-reversed")+": "+reverse)).font(.caption).textSelection(.enabled)
                        }
                    }
                    Button("Manage saved accounts") { openSettings(.accounts) }
                    if let error = model.accountsError { Text((privacyMode ? model.localized("Hidden in Privacy mode") : error)).font(.caption).foregroundStyle(.orange) }
                    Text("Changing the selection does not change the queued jobs.").font(.caption).foregroundStyle(.secondary)
                }
                if model.operation == .decrypt {
                    Menu {
                        ForEach(model.workspaceGroups,id:\.self){group in Button(group){model.exportGameWorkspace(group)}}
                        Button("Choose folder in Files"){openImport(.export)}
                    } label: {Label("Export Decrypted Game ZIP",systemImage:"archivebox")}
                    .disabled(model.busy || model.publishingFiles)
                    Text("Exports all decrypted slots to Files → GarlicTransfer → Exports. Import this ZIP under Encrypt, not Decrypt. Limit 128 MiB.").font(.caption).foregroundStyle(.secondary)
                    if model.exportingWorkspace {ProgressView("Creating ZIP…")}
                    if !model.workspaceStatus.isEmpty {Text(model.localized(privacyMode ? "Hidden in Privacy mode" : model.workspaceStatus)).font(.caption).textSelection(.enabled)}
                    if let url=model.workspaceExport {ShareLink(item:url){Label("Share Workspace ZIP",systemImage:"square.and.arrow.up")}}
                }
                Button {openImport(.files)} label: { Label("Import files",systemImage:"folder.badge.plus") }.disabled(model.busy)
                if model.operation != .decrypt {
                    Button {openLocalZIPs()} label:{Label("Import local ZIPs",systemImage:"archivebox")}.disabled(model.busy)
                }
                Text(model.localized(privacyMode ? (model.busy ? "Processing queue" : "Queue status hidden") : model.queueDisplayStatus)).font(.caption).textSelection(.enabled)
                let pendingCount=model.currentBatch(model.operation).filter{$0.phase != "done"}.count
                if pendingCount>0 {
                    Label("\(pendingCount) save(s) queued",systemImage:"tray.full").font(.caption).foregroundStyle(accent)
                }
                Button("Start / resume queue") { model.runQueue(model.operation) }.disabled(model.busy || !model.backendReady || !model.currentBatch(model.operation).contains(where:{$0.phase != "done"}))
                if model.busy { Button("Pause",role:.cancel) {model.cancel()} }
            }
            if !model.pendingQueue(model.operation).isEmpty {
                Section("Queued files") {
                    queueClearButton
                    ForEach(model.pendingQueue(model.operation)) {item in
                        VStack(alignment:.leading,spacing:5) {
                            Text(item.filename).lineLimit(2)
                            Text(model.localized(privacyMode ? item.phase.capitalized : model.queueMessage(item))).font(.caption).foregroundStyle(.secondary)
                            queueRemoveButton(item)
                        }
                    }
                }
            }
            if model.operation == .decrypt && !model.downloadedFiles.isEmpty {
                downloadedGameSection
            }
            Section(model.operation == .decrypt ? "Decrypted results & Account IDs" : "Completed results") {
                if !model.items.contains(where:{$0.phase=="done" && $0.operation==model.operation}) { Text("No completed results for this operation yet.").foregroundStyle(.secondary) }
                if !model.exportResults(model.operation).isEmpty {
                    ShareLink(items:model.exportResults(model.operation)) {Label("Export all results",systemImage:"square.and.arrow.up.on.square")}
                    if model.operation != .decrypt {Button("Upload to PS5") {showUpload=true}.disabled(!model.canDownload)}
                }
                if model.items.contains(where:{$0.phase=="done" && $0.operation == .decrypt}) {
                    Button("Encrypt selected decrypted results") { handoff = HandoffDraft(operation:.encrypt) }.disabled(model.busy)
                }
                if model.items.contains(where:{$0.phase=="done" && $0.operation == .encrypt}) {
                    Button("Resign selected encrypted results") { handoff = HandoffDraft(operation:.resign) }.disabled(model.busy)
                }
                completedGameGroups
            }
            }.listRowBackground(usesCustomSurfaces ? surface : nil)
        }.modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground)).navigationTitle("Saves")
        .searchable(text:$saveGameSearch,placement:.navigationBarDrawer(displayMode:.always),prompt:Text("Search saved games or files"))
        .confirmationDialog(saveDeletion?.groupTitle.map{"Delete all saves in \($0)?"} ?? "Delete local save?",
            isPresented:Binding(get:{saveDeletion != nil},set:{if !$0 {saveDeletion=nil}}),titleVisibility:.visible,presenting:saveDeletion) { request in
            Button(request.groupTitle == nil ? "Delete save and linked results" : "Delete all \(request.ids.count) saves and linked results",role:.destructive){
                model.deleteLocalSaves(request.ids)
                saveDeletion=nil
            }.disabled(!model.canManageSaves || !request.ids.isSubset(of:model.deletableSaveIDs))
            Button("Cancel",role:.cancel){saveDeletion=nil}
        } message: { request in
            Text((request.scope.map{"\($0): all \(request.ids.count) saves in this group, including any hidden by search. "} ?? "")+model.deletionDescription(request.ids))
        }
    }
    @ViewBuilder private var queueClearButton:some View {
        let ids=model.removableQueueIDs(model.operation)
        if !ids.isEmpty {
            Button(role:.destructive){queueRemovalIDs=ids} label:{
                Label("Clear pending queue (\(ids.count))",systemImage:"trash")
            }
        }
    }
    @ViewBuilder private func queueRemoveButton(_ item:Item)->some View {
        if item.phase != "done" {
            if model.canRetryUnconfirmed(item) {
                Text("Upload interrupted. Check the dashboard before retrying.").font(.caption).foregroundStyle(.secondary)
                Link("Check GarlicSaves dashboard",destination:model.workerDashboard)
                Button("Retry submission"){retryQueueID=item.id}.buttonStyle(.borderless)
            } else if item.phase=="local-interrupted" && !model.busy {
                Text("Local job stopped. Start / resume to run it again from the original input. No remote job exists.").font(.caption).foregroundStyle(.secondary)
            } else if item.job != nil && !model.busy {
                Text("Tap Start / resume queue to recover the accepted job.").font(.caption).foregroundStyle(.secondary)
            }
            if model.canRemoveQueueItem(item) {
                Button(role:.destructive){queueRemovalIDs=[item.id]} label:{
                    Label("Remove from queue",systemImage:"minus.circle")
                }.buttonStyle(.borderless)
            }
        }
    }
    private var activity: some View {
        List {
            Group {
            Section("Processing queue") {
                Text(model.localized(privacyMode ? (model.busy ? "Processing queue" : "Queue status hidden") : model.queueDisplayStatus)).font(.callout).textSelection(.enabled)
                Picker("Process",selection:$model.operation) {
                    ForEach(GarlicCore.Operation.allCases,id:\.self) {Text(LocalizedStringKey($0.rawValue.capitalized)).tag($0)}
                }.pickerStyle(.segmented).disabled(model.busy)
                if progress.total>0 {
                    ProgressView(value:Double(progress.done),total:Double(progress.total)).tint(.green)
                    Text("\(progress.done) of \(progress.total) in current batch").font(.caption)
                }
                Button("Start / resume queue") { model.runQueue() }.disabled(model.busy || !model.currentBatch(model.operation).contains(where:{$0.phase != "done"}) || !model.backendReady)
                NavigationLink("View full activity log") {ReportLogView(model:model)}
                if model.busy { Button("Pause",role:.cancel) { model.cancel() } }
            }
            Section(progress.total == 0 && !model.currentBatch(model.operation).isEmpty ? "Last completed batch" : "Files") {
                if model.currentBatch(model.operation).isEmpty { Text("Import files from the Saves tab.").foregroundStyle(.secondary) }
                queueClearButton
                ForEach(model.currentBatch(model.operation)) { item in
                    VStack(alignment:.leading,spacing:6) {
                        Label(item.filename,systemImage:item.phase == "done" ? "checkmark.circle.fill" : "clock").lineLimit(2)
                        Text("\(model.localized(item.operation.rawValue.capitalized)) · \(model.localized(privacyMode ? item.phase.capitalized : model.queueMessage(item)))").font(.caption).foregroundStyle(.secondary)
                        queueRemoveButton(item)
                        if let url = model.resultURL(item) { ShareLink(item:url) { Label("Export ZIP",systemImage:"square.and.arrow.up") } }
                        if item.operation == .decrypt && item.phase == "done" { ownerDetails(item) }
                        if item.phase == "done" {
                            if item.operation == .decrypt {
                                Button("Encrypt this result") { handoff = HandoffDraft(operation:.encrypt,initial:item.id) }.buttonStyle(.borderless).disabled(model.busy)
                            } else if item.operation == .encrypt {
                                Button("Resign this result") { handoff = HandoffDraft(operation:.resign,initial:item.id) }.buttonStyle(.borderless).disabled(model.busy)
                            }
                        }
                    }
                }
            }
            }.listRowBackground(usesCustomSurfaces ? surface : nil)
        }.modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground)).navigationTitle("Activity")
    }
    @ViewBuilder private func ownerDetails(_ item: Item) -> some View {
        if let id = item.ownerID {
            Text("Account ID").font(.caption).foregroundStyle(.secondary)
            Text((privacyMode ? model.localized("Hidden in Privacy mode") : id)).font(.system(.subheadline,design:.monospaced)).textSelection(.enabled)
            if let existing = model.psnAccounts.accounts.first(where: { $0.accountID == id }) {
                Label("Saved as \(model.privacyAccountName(existing,enabled:privacyMode))",systemImage:"checkmark.circle.fill").font(.caption).foregroundStyle(.green)
            } else {
                Button {
                    accountEditor = AccountDraft(name:"",accountID:id)
                } label: { Label("Add to profile",systemImage:"person.crop.circle.badge.plus") }
                    .disabled(model.busy)
            }
        } else {
            Text(model.localized(privacyMode ? "Account details hidden" : item.ownerError ?? "Account ID has not been inspected.")).font(.caption).foregroundStyle(.secondary)
            Button("Read Account ID") { model.inspectOwner(item.id) }.disabled(model.busy)
        }
    }
    private func openSettings(_ page:SettingsPage) {
        settingsPath=[page]
        tab = .settings
    }
    private func settingsHeader(_ title:String)->some View {
        Text(LocalizedStringKey(title)).font(.headline.weight(.semibold)).foregroundStyle(Color(uiColor:.label)).textCase(nil)
            .accessibilityAddTraits(.isHeader)
    }
    private func settingsRow(_ title:String,symbol:String,detail:String?=nil,detailColor:Color = .secondary,external:Bool=false)->some View {
        HStack(spacing:10) {
            Image(systemName:symbol).font(.system(size:19,weight:.medium)).foregroundStyle(accent)
                .frame(width:26).accessibilityHidden(true)
            Text(LocalizedStringKey(title)).font(.subheadline).foregroundStyle(external ? accent : Color.primary)
                .frame(maxWidth:.infinity,alignment:.leading)
            if let detail {
                Text(detail).font(.caption).foregroundStyle(detailColor)
                    .multilineTextAlignment(.trailing)
            }
        }.accessibilityElement(children:.combine)
    }
    private func supporterBenefit(_ title:String,detail:String,symbol:String)->some View {
        HStack(alignment:.center,spacing:12) {
            Image(systemName:symbol).font(.system(size:24,weight:.semibold))
                .foregroundStyle(accent).frame(width:34).accessibilityHidden(true)
            VStack(alignment:.leading,spacing:2) {
                Text(LocalizedStringKey(title)).font(.subheadline.weight(.semibold))
                Text(LocalizedStringKey(detail)).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }
            Spacer(minLength:0)
        }.accessibilityElement(children:.combine)
    }
    @ViewBuilder private var supportSettingsCard:some View {
        if let account=model.garlicSavesAccount,let membership=account.membership() {
            SupporterMembershipCard(membership:membership,accent:accent,dashboard:model.workerDashboard,preview:false,username:privacyMode ? nil : account.username)
        } else if model.credentials != nil && (model.accountStatusLoading || model.accountStatusUnavailable || model.garlicSavesAccount==nil) {
            VStack(spacing:12) {
                Image(systemName:"heart").font(.title).foregroundStyle(accent)
                Text("GarlicSaves support").font(.headline)
                if model.accountStatusLoading {ProgressView("Checking account…")}
                else {
                    Text("Supporter status unavailable.").font(.caption).foregroundStyle(.secondary)
                    Button("Refresh supporter status"){Task{await model.refreshAccountStatus(force:true)}}
                }
                Link("GarlicSaves dashboard",destination:model.workerDashboard).font(.subheadline)
            }.frame(maxWidth:.infinity).padding(.vertical,9)
        } else {
            supportOfferCard
        }
    }
    private var supportOfferCard:some View {
        VStack(spacing:13) {
            Image(systemName:"heart").font(.system(size:33,weight:.semibold))
                .foregroundStyle(.pink).accessibilityHidden(true)
            Text("Support GarlicSaves").font(.title2.bold()).multilineTextAlignment(.center)
            VStack(alignment:.leading,spacing:11) {
                supporterBenefit("Priority Queue",detail:"Get priority job processing.",symbol:"bolt.fill")
                supporterBenefit("Faster Decryption & Encryption",detail:"Spend less time waiting for saves.",symbol:"timer")
                supporterBenefit("No API Job Rate Limits",detail:"Process jobs without API job rate limits.",symbol:"infinity")
            }.frame(maxWidth:.infinity,alignment:.leading)
            Divider()
            ViewThatFits(in:.horizontal) {
                HStack(alignment:.top,spacing:14) {
                    VStack(alignment:.leading,spacing:3) {
                        Text("One-time").font(.caption.weight(.medium)).foregroundStyle(.secondary)
                        Text("$5 for 30 days").font(.subheadline.weight(.semibold)).fixedSize()
                        Text("No automatic renewal").font(.caption).foregroundStyle(.secondary)
                    }.frame(maxWidth:.infinity,alignment:.leading)
                    Divider()
                    VStack(alignment:.leading,spacing:3) {
                        Text("Monthly").font(.caption.weight(.medium)).foregroundStyle(.secondary)
                        Text("$5 per month").font(.subheadline.weight(.semibold)).fixedSize()
                        Text("Auto-renews, cancel anytime").font(.caption).foregroundStyle(.secondary)
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }.fixedSize(horizontal:false,vertical:true)
                VStack(alignment:.leading,spacing:6) {
                    Text("One-time: $5 for 30 days").font(.subheadline.weight(.semibold))
                    Text("No automatic renewal").font(.caption).foregroundStyle(.secondary)
                    Text("Monthly: $5 per month").font(.subheadline.weight(.semibold))
                    Text("Auto-renews, cancel anytime").font(.caption).foregroundStyle(.secondary)
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
            Link(destination:URL(string:"https://garlicsaves.com/donate/priority")!) {
                Text("Get Priority").font(.subheadline.weight(.semibold))
                    .frame(maxWidth:.infinity).frame(minHeight:32)
            }.buttonStyle(.borderedProminent).controlSize(.small).buttonBorderShape(.roundedRectangle(radius:10))
            Link("Already a supporter? View your GarlicSaves dashboard",destination:model.workerDashboard)
                .font(.caption).multilineTextAlignment(.center)
        }.frame(maxWidth:.infinity).padding(.vertical,9)
    }
    @State private var showFeedbackOptions=false
    private func openFeedback(bug:Bool) {
        let backend = model.useLocalWorker ? "Local JB Worker (Experimental)" : "GarlicSaves"
        let url = FeedbackReport.issueURL(bug:bug,backend:backend,proxyEnabled:!model.proxyAddress.isEmpty)
        if let url {openURL(url)}
    }
    private var settings: some View {
        List {
            Group {
            Section {
                supportSettingsCard
                    .listRowInsets(EdgeInsets(top:12,leading:20,bottom:12,trailing:20))
            }
            Section {
                NavigationLink(value:SettingsPage.about) {
                    settingsRow("About GarlicTransfer",symbol:"info.circle")
                }
                NavigationLink(value:SettingsPage.updates) {
                    settingsRow("Check for Updates",symbol:"arrow.triangle.2.circlepath",detail:updates.updateAvailable ? model.localized("Available") : nil,detailColor:accent)
                }
                Button {showFeedbackOptions=true} label: {
                    settingsRow("Submit Feedback",symbol:"bubble.left.and.exclamationmark.bubble.right",external:true)
                }
            } footer: {
                Text("Report bugs or suggest improvements on GitHub. Review your report before posting and never include private account or save data.")
            }
            Section {
                Toggle(isOn:$privacyMode) {
                    settingsRow("Privacy Mode",symbol:"eye.slash")
                }
            }
            Section {
                NavigationLink(value:SettingsPage.garlicSaves) {
                    settingsRow("Oracle / GarlicSaves",symbol:"checkmark.shield",detail:model.localized(model.useLocalWorker ? "Local" : (model.credentials == nil ? "Not authorized" : "Remote")),detailColor:model.backendReady ? .green : .orange)
                }
                NavigationLink(value:SettingsPage.accounts) {
                    settingsRow("PSN Accounts",symbol:"person.crop.circle")
                }
            } header: {settingsHeader("Accounts")}
            Section {
                NavigationLink(value:SettingsPage.appearance) {
                    settingsRow("Appearance",symbol:"paintbrush")
                }
                NavigationLink(value:SettingsPage.network) {
                    settingsRow("Networking",symbol:"network")
                }
                NavigationLink(value:SettingsPage.language) {
                    settingsRow("Language",symbol:"globe")
                }
                NavigationLink(value:SettingsPage.background) {
                    settingsRow("Background Work",symbol:"clock.arrow.circlepath")
                }
                NavigationLink(value:SettingsPage.experimental) {
                    settingsRow("Experimental Features",symbol:"flask")
                }
            } header: {settingsHeader("Features")}
            Section {
                NavigationLink(value:SettingsPage.files) {
                    settingsRow("Files & Storage",symbol:"folder")
                }
            } header: {settingsHeader("Misc")}
            }.listRowBackground(usesCustomSurfaces ? surface : nil)
        }.listStyle(.insetGrouped)
        .listSectionSpacing(10)
        .environment(\.defaultMinListRowHeight,44)
        .modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground))
        .navigationTitle(model.localized("Settings"))
        .alert("Submit Feedback",isPresented:$showFeedbackOptions) {
            Button("Bug Report") {openFeedback(bug:true)}
            Button("Other") {openFeedback(bug:false)}
            Button("Cancel",role:.cancel) {}
        }
        .task {await model.refreshAccountStatus()}
    }
    @ViewBuilder private func settingsDestination(_ page:SettingsPage)->some View {
        switch page {
        case .updates: AppUpdatesView(monitor:updates)
        case .garlicSaves: garlicSavesSettings
        case .localWorker: LocalJBWorkerSettingsView(model:model).modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground))
        case .accounts: accountSettings
        case .appearance: appearanceSettings
        case .network: networkSettings
        case .language: LanguageSettingsView(model:model).modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground))
        case .background: backgroundSettings
        case .files: filesSettings
        case .experimental: ExperimentalView(model:model).modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground))
        case .about: aboutSettings
        }
    }
    @State private var oracleMessage=""
    private var garlicSavesSettings:some View {
        List {
            Group {
            Section("GarlicSaves") {
                Label(model.credentials == nil ? "Not authorized" : (model.credentials?.installation_id.isEmpty == true ? "Server key configured" : "Authorized"),systemImage:model.credentials == nil ? "exclamationmark.circle" : "checkmark.shield")
                if model.credentials == nil || model.credentials?.installation_id.isEmpty == true {
                    Button("Authorize this installation") { model.authorize() }.disabled(model.busy)
                }
                if let code = model.authorization {
                    Text((privacyMode ? model.localized("Hidden in Privacy mode") : "Code: \(code.user_code)")).textSelection(.enabled)
                    Link("Open approval page",destination:code.verification_uri)
                }
                if model.credentials == nil || model.authorization != nil {
                    Text(model.localized(privacyMode ? (model.busy ? "Work in progress" : "See Activity for progress") : model.status)).font(.caption).foregroundStyle(.secondary)
                    if model.busy { Button("Pause",role:.cancel) { model.cancel() } }
                }
                Link("GarlicSaves dashboard",destination:model.workerDashboard)
            }
            Section("Local JB Worker - Experimental") {
                Toggle("Local JB PS5 oracle",isOn:Binding(get:{model.useLocalWorker},set:{local in
                    do{try model.selectBackend(local:local);oracleMessage=""}catch{oracleMessage=error.localizedDescription}
                })).disabled(!model.canSwitchBackend)
                Text("Turn off to use GarlicSaves.").font(.caption).foregroundStyle(.secondary)
                NavigationLink(value:SettingsPage.localWorker) {
                    settingsRow("Configure JB worker",symbol:"gamecontroller",detail:privacyMode ? (model.localConfig == nil ? nil : "Hidden") : model.localConfig?.ip)
                }
                Text("Uses your selected jailbroken PS5 for pairing and save processing, one job at a time.").font(.caption).foregroundStyle(.secondary)
                if !oracleMessage.isEmpty {Text(model.localized(privacyMode ? "Hidden in Privacy mode" : oracleMessage)).font(.caption).foregroundStyle(.secondary)}
            }
            }.listRowBackground(usesCustomSurfaces ? surface : nil)
        }.listStyle(.insetGrouped).modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground)).navigationTitle("Oracle")

    }
    private var accountSettings:some View {
        List {
            Group {
            Section("PSN accounts") {
                if model.psnAccounts.accounts.isEmpty { Text("No saved accounts").foregroundStyle(.secondary) }
                ForEach(model.psnAccounts.accounts) { saved in
                    Button {
                        accountEditor = AccountDraft(id:saved.id,name:saved.name,accountID:saved.accountID)
                    } label: {
                        HStack {
                            VStack(alignment:.leading,spacing:4) {
                                Text(model.privacyAccountName(saved,enabled:privacyMode)).foregroundStyle(.primary)
                                Text((privacyMode ? model.localized("Hidden in Privacy mode") : saved.accountID)).font(.system(.caption,design:.monospaced)).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Image(systemName:"pencil").foregroundStyle(accent)
                        }
                    }.disabled(model.busy)
                    .swipeActions {
                        Button(role:.destructive) { deleteAccount = saved } label: { Label("Delete",systemImage:"trash") }
                            .disabled(model.busy)
                    }
                }
                Button { accountEditor = AccountDraft() } label: { Label("Add account",systemImage:"person.crop.circle.badge.plus") }.disabled(model.busy)
                NavigationLink("Find PSN Account ID") { FindingAccountIDView() }
                Text("Save a display name and the exact 16-character hexadecimal PSN Account ID. These are stored on your device.").font(.caption).foregroundStyle(.secondary)
                if let error = model.accountsError { Text((privacyMode ? model.localized("Hidden in Privacy mode") : error)).font(.caption).foregroundStyle(.orange) }
            }
            }.listRowBackground(usesCustomSurfaces ? surface : nil)
        }.listStyle(.insetGrouped).modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground)).navigationTitle("PSN Accounts")
        .confirmationDialog("Remove saved account?",isPresented:Binding(get:{ deleteAccount != nil },set:{ if !$0 { deleteAccount = nil } }),titleVisibility:.visible) {
            Button("Remove",role:.destructive) {
                if let saved = deleteAccount { model.removeAccount(saved.id) }
                deleteAccount = nil
            }
            Button("Cancel",role:.cancel) { deleteAccount = nil }
        } message: {
            Text("Existing queued jobs keep their original account ID.")
        }
    }
    @State private var pickingSkin=false
    private var appearanceSettings:some View {
        List {
            Section("Game artwork") {
                Toggle("Game cover thumbnails",isOn:$downloadGameCovers)
                Text("Downloads artwork from PlayStation's image CDN and caches it on this device.").font(.caption).foregroundStyle(.secondary)
            }
            Section {
                Picker("Appearance",selection:Binding(get:{model.appearanceMode},set:{model.setAppearanceMode($0)})) {
                    ForEach(AppearanceMode.allCases,id:\.self){mode in Text(LocalizedStringKey(mode.rawValue)).tag(mode)}
                }.pickerStyle(.segmented).accessibilityLabel("Color appearance")
            }
            Section {
                ScrollView(.horizontal) {
                    HStack(spacing:11) {
                        ForEach(MobileTheme.allCases,id:\.self){theme in
                            appearanceThemeCard(theme)
                        }
                    }.padding(.horizontal,2).padding(.vertical,3)
                }.scrollIndicators(.hidden)
                .listRowInsets(EdgeInsets(top:0,leading:0,bottom:0,trailing:0))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            } header: {settingsHeader("Theme")}
            Section {
                ColorPicker("Custom Theme Color",selection:Binding(get:{accent},set:{model.setCustomAccent($0)}),supportsOpacity:false)
                if model.customAccentHex != nil {
                    Button("Reset to theme color"){model.resetCustomAccent()}
                }
            }
            Section {
                Button {
                    model.reportSkinEvent("Choose a skin ZIP or JSON.")
                    pickingSkin=true
                } label:{
                    Label("Import Skin",systemImage:"square.and.arrow.down")
                }.disabled(model.importingSkin || pickingSkin)
                Button {model.importSkinFolder()} label:{
                    Label("Import from Skins folder",systemImage:"folder")
                }.disabled(model.importingSkin || pickingSkin)
                if model.importingSkin {ProgressView()}
                ForEach(model.localSkins.skins){skin in
                    Button {model.selectSkin(skin.id)} label:{
                        HStack(spacing:12) {
                            Circle().fill(skin.accent).frame(width:24,height:24)
                            VStack(alignment:.leading,spacing:3) {
                                Text(skin.definition.name).foregroundStyle(.primary)
                                Text(skin.definition.usesNativeEBTLayout ? model.localized("Light & Dark · Native layout") : model.localized(skin.definition.mode.capitalized)+(skin.definition.desktopLayout ? " · "+model.localized("Native colors") : "")).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if model.activeSkin?.id==skin.id {Image(systemName:"checkmark").foregroundStyle(accent)}
                        }
                    }.swipeActions {
                        Button(role:.destructive){model.removeSkin(skin.id)} label:{Label("Delete",systemImage:"trash")}
                    }
                    .accessibilityAddTraits(model.activeSkin?.id==skin.id ? .isSelected : [])
                }
                if !model.skinStatus.isEmpty {Text(model.localized(privacyMode ? "Hidden in Privacy mode" : model.skinStatus)).font(.caption).foregroundStyle(.secondary)}
            } header:{settingsHeader("Skins")}
        }.listStyle(.insetGrouped)
        .listSectionSpacing(18)
        .modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground))
        .navigationTitle("Appearance")
        .onAppear {model.prepareSkinFolder()}
        .sheet(isPresented:$pickingSkin) {
            SkinDocumentPicker(onPick:{url in
                model.importSkinFile(url)
                pickingSkin=false
            },onCancel:{
                model.reportSkinEvent("Skin selection cancelled.")
                pickingSkin=false
            })
        }
    }
    private func appearanceThemeCard(_ theme:MobileTheme)->some View {
        let selected=model.activeSkin==nil && model.theme==theme
        return Button {
            model.setTheme(theme)
        } label:{
            VStack(spacing:8) {
                Circle().fill(theme.accent)
                    .frame(width:32,height:32)
                    .overlay {Circle().strokeBorder(Color.primary.opacity(0.16),lineWidth:2)}
                    .accessibilityHidden(true)
                Text(LocalizedStringKey(theme.rawValue)).font(.caption).foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal:false,vertical:true)
            }.padding(.horizontal,8).padding(.vertical,12)
                .frame(minHeight:90).frame(width:106)
                .background(Color(uiColor:.secondarySystemGroupedBackground),in:RoundedRectangle(cornerRadius:20))
                .overlay {RoundedRectangle(cornerRadius:20).strokeBorder(selected ? accent : Color.clear,lineWidth:2)}
        }.buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
    private var networkSettings:some View {
        List {
            Group {
            Section("Local network") {
                Toggle("Automatically reconnect PS5",isOn:Binding(get:{model.autoReconnect},set:{model.setAutoReconnect($0)}))
                Text("Restore your saved console when the app opens or returns to the foreground. Retry while the app is active if the console is offline. No transfer is started automatically.").font(.caption).foregroundStyle(.secondary)
                Button("Open iOS app settings") {
                    if let url = URL(string:UIApplication.openSettingsURLString) { openURL(url) }
                }
                Text("Allow Local Network access. Automatic discovery checks the saved address first, then up to 1,022 addresses on the current private Wi-Fi subnet. Enter the IP manually if your console is outside that search range.").font(.caption).foregroundStyle(.secondary)
            }
            Section("Network Proxy") {
                OnlineProxyView(model:model)
            }
            Section("Diagnostics") {
                NavigationLink {NetworkDiagnosticsView()} label:{Label("Network Diagnostics",systemImage:"network")}
                    .disabled(model.busy)
                Text("Run socket and port diagnostics only when you are not transferring files.").font(.caption).foregroundStyle(.secondary)
            }
            }.listRowBackground(usesCustomSurfaces ? surface : nil)
        }.listStyle(.insetGrouped).modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground)).navigationTitle("Networking")

    }
    private var backgroundSettings:some View {
        List {
            Group {
            Section("Background work") {
                Toggle("Keep screen awake during work",isOn:Binding(get:{model.keepAwake},set:{model.setKeepAwake($0)}))
                Toggle("Continue work in background",isOn:Binding(get:{model.backgroundWork},set:{model.setBackgroundWork($0)})).disabled(model.busy)
                Text("iOS grants background time at its discretion. Keep the app open for long PS5 transfers. Known worker jobs can resume, interrupted PS5 transfers may need a new session. Active save data remains accessible after the first unlock until reboot. Credentials remain protected by Keychain.").font(.caption).foregroundStyle(.secondary)
            }
            }.listRowBackground(usesCustomSurfaces ? surface : nil)
        }.listStyle(.insetGrouped).modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground)).navigationTitle("Background Work")

    }
    @State private var filesUpdateAlert=false
    @State private var requestedFilesUpdate=false
    private var filesSettings:some View {
        List {
            Group {
            Section("Files") {
                Button {
                    requestedFilesUpdate=true
                    model.publishExistingFiles()
                } label: {
                    Label(LocalizedStringKey(model.publishingFiles ? "Updating…" : "Update Files"),systemImage:"arrow.clockwise")
                }.disabled(model.publishingFiles)
            }
            Section("Save management") {
                NavigationLink {DeleteSavesView(model:model)} label:{Label("Delete Saves",systemImage:"trash")}
            }
            }.listRowBackground(usesCustomSurfaces ? surface : nil)
        }.listStyle(.insetGrouped).modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground)).navigationTitle("Files & Storage")
        .onChange(of:model.publishingFiles){_,publishing in
            if !publishing && requestedFilesUpdate {
                requestedFilesUpdate=false;filesUpdateAlert=true
            }
        }
        .alert("Update Files",isPresented:$filesUpdateAlert) {
            Button("OK",role:.cancel){}
        } message:{Text(model.localized(privacyMode ? "Hidden in Privacy mode" : model.filesStatus))}

    }
    private var aboutSettings:some View {
        List {
            Group {
            Section("About") {
                Text("GarlicTransfer iOS • \(AppBuild.display)")
                Link("GarlicTransfer iOS GitHub",destination:URL(string:"https://github.com/jxz4y/GarlicTransfer-iOS")!)
                Link("Original GarlicTransfer project",destination:URL(string:"https://github.com/earthonion/GarlicTransfer")!)
                Text("PS5 downloads, editable workspaces and experimental uploads. Keep original backups.").font(.caption).foregroundStyle(.secondary)
            }
            }.listRowBackground(usesCustomSurfaces ? surface : nil)
        }.listStyle(.insetGrouped).modifier(EBTListStyle(enabled:usesEBT,skinBackground:skinListBackground)).navigationTitle("About GarlicTransfer")

    }

}

private struct AccountDraft: Identifiable {
    var id: UUID?
    var name = ""
    var accountID = ""
}
@MainActor private struct AccountEditorView: View {
    @AppStorage("privacyMode") private var privacyMode=false
    let draft: AccountDraft
    @ObservedObject var model: Model
    var allowDownloadSession = false
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var accountID = ""
    @State private var error: String?
    var body: some View {
        NavigationStack {
            Form {
                Section("Account details") {
                    PrivacyTextField("Name or PSN username",text:$name)
                    PrivacyTextField("16-character Account ID",text:limitedAccountIDBinding($accountID)).textInputAutocapitalization(.never).autocorrectionDisabled()
                    if let reverse = AccountID.reversed(accountID.trimmingCharacters(in:.whitespacesAndNewlines)) {
                        Text((privacyMode ? model.localized("Hidden in Privacy mode") : model.localized("Byte-reversed")+": "+reverse)).font(.caption).textSelection(.enabled)
                    }
                }
                if let error { Text((privacyMode ? model.localized("Hidden in Privacy mode") : error)).foregroundStyle(.orange) }
                NavigationLink("Find Account ID") { FindingAccountIDView() }
                Text("The name is a local label. The exact hexadecimal ID is used for save operations, it is not automatically reversed.").font(.caption).foregroundStyle(.secondary)
            }
            .navigationTitle(draft.id == nil ? "Add account" : "Edit account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement:.confirmationAction) {
                    Button("Save") {
                        do {
                            try model.saveAccount(id:draft.id,name:name,accountID:accountID)
                            dismiss()
                        } catch { self.error = error.localizedDescription }
                    }.disabled(model.busy && !(allowDownloadSession && model.downloading && (model.downloadPhase == "select" || model.downloadPhase == "finish")))
                }
            }
            .onAppear { name = draft.name; accountID = draft.accountID }
        }
    }
}

private struct FindingAccountIDView: View {
    var body: some View {
        List {
            Section("Find your ID on PS5") {
                Text("1. Connect to your paired PS5, then tap Download Saves.")
                Text("2. Connect and browse saves. Under PSN Profiles, find your profile and copy its Account ID.")
                Text("3. Tap Add to profile to save it to PSN Accounts, or copy the ID into the Encrypt or Resign account field.")
                Text("If the catalogue has no Account ID, download a save belonging to that profile and decrypt it. The completed result shows its Account ID when available.")
            }
            Section("Find your ID on PS4") {
                Text("Copy a save to USB using the PS4's saved data settings. On a computer, open USB:/PS4/SAVEDATA/. The 16-character hexadecimal folder name is the account ID.")
            }
            Section("Account ID example") {
                Text("0123456789abcdef").font(.system(.body,design:.monospaced)).textSelection(.enabled)
                Text("An Account ID is not your PSN username. Keep the exact value from the save. Missing or inconsistent metadata may prevent detection.").font(.caption)
            }
        }.navigationTitle("Finding your Account ID").navigationBarTitleDisplayMode(.inline)
    }
}


private struct HandoffDraft: Identifiable {
    let id = UUID()
    let operation: GarlicCore.Operation
    var initial: UUID?
}
@MainActor private struct HandoffView: View {
    @AppStorage("privacyMode") private var privacyMode=false
    let draft:HandoffDraft
    @ObservedObject var model:Model
    let submit:([UUID],String)->Void
    @Environment(\.dismiss) private var dismiss
    @State private var selected:Set<UUID> = []
    @State private var accountID:UUID?
    @State private var manual=""
    private var candidates:[Item] { model.items.filter{$0.phase=="done" && $0.operation == (draft.operation == .encrypt ? .decrypt : .encrypt)} }
    private var target:String { model.psnAccounts.accounts.first{$0.id==accountID}?.accountID ?? manual.trimmingCharacters(in:.whitespacesAndNewlines).lowercased() }
    var body:some View {
        NavigationStack {
            Form {
                Section("Choose results") {
                    Button(LocalizedStringKey(selected.count==candidates.count ? "Deselect all" : "Select all")) {
                        selected = selected.count==candidates.count ? [] : Set(candidates.map(\.id))
                    }
                    ForEach(candidates) { item in
                        Toggle(isOn:Binding(get:{selected.contains(item.id)},set:{value in if value { selected.insert(item.id) } else { selected.remove(item.id) }})) {
                            VStack(alignment:.leading) {
                                Text(item.filename)
                                if let owner=item.ownerID { Text((privacyMode ? model.localized("Hidden in Privacy mode") : owner)).font(.caption).foregroundStyle(.secondary) }
                                else if !item.account.isEmpty { Text((privacyMode ? model.localized("Hidden in Privacy mode") : item.account)).font(.caption).foregroundStyle(.secondary) }
                            }
                        }
                    }
                }
                Section("Target account") {
                    Picker("Account",selection:$accountID) {
                        Text("Enter manually").tag(nil as UUID?)
                        ForEach(model.psnAccounts.accounts) { account in Text(model.privacyAccountName(account,enabled:privacyMode)).tag(Optional(account.id)) }
                    }
                    if accountID==nil { PrivacyTextField("16-character Account ID",text:limitedAccountIDBinding($manual)).textInputAutocapitalization(.never).autocorrectionDisabled() }
                    else { Text((privacyMode ? model.localized("Hidden in Privacy mode") : target)).font(.system(.caption,design:.monospaced)).textSelection(.enabled) }
                }
                Section {
                    Text(LocalizedStringKey(draft.operation == .encrypt ? "Each selected save is rebuilt from its current Files workspace. Keep it in its original location. Existing private backups stay unchanged." : "Each selected result becomes a separate job. Existing files stay unchanged.")).font(.caption)
                }
            }
            .navigationTitle(LocalizedStringKey(draft.operation == .encrypt ? "Encrypt results" : "Resign results"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement:.confirmationAction) {
                    Button("Queue \(selected.count)") { submit(candidates.filter{selected.contains($0.id)}.map(\.id),target); dismiss() }
                        .disabled(selected.isEmpty || !AccountID.valid(target) || model.busy)
                }
            }
            .onAppear {
                selected=draft.initial.map{Set([$0])} ?? Set(candidates.map(\.id))
                accountID=model.psnAccounts.selectedID
            }
        }
    }
}

@MainActor private struct DownloadView: View {
    @AppStorage("privacyMode") private var privacyMode=false
    @ObservedObject var model: Model
    let onSaves: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var selection: Set<UInt32> = []
    @State private var confirmReboot = false
    @State private var confirmCancel = false
    @State private var ownerFilter = ""
    @State private var search = ""
    @State private var accountEditor: AccountDraft?

    private var owners: [String] {
        Array(Set(model.downloadEntries.map(\.owner))).sorted()
    }
    private var entryIDs: [UInt32] { model.downloadEntries.map(\.id) }
    private func ownerName(_ id: String) -> String {
        model.downloadEntries.first(where: { $0.owner == id })?.ownerName ?? id
    }
    private var visible: [ConsoleSaveEntry] {
        let filtered = model.downloadEntries.filter { entry in
            (ownerFilter.isEmpty || entry.owner == ownerFilter) &&
            GameTitles.index.matches(query: search, values: [entry.title, entry.titleID, entry.ownerName, entry.owner])
        }
        return filtered.sorted {
            if $0.title != $1.title {
                return $0.title.localizedStandardCompare($1.title) == .orderedAscending
            }
            return $0.id < $1.id
        }
    }
    private var selectedBytes:UInt64 {
        model.downloadEntries.filter{selection.contains($0.id)}.reduce(0){sum,entry in
            sum+UInt64(max(0,min(entry.size,512*1024*1024)))
        }
    }
    private var visibleOwners: [String] {
        Array(Set(visible.map(\.owner))).sorted()
    }
    private func entries(for owner: String) -> [ConsoleSaveEntry] {
        visible.filter { $0.owner == owner }
    }
    private func selectionBinding(_ id: UInt32) -> Binding<Bool> {
        Binding(get: { selection.contains(id) }, set: { value in
            if value { selection.insert(id) } else { selection.remove(id) }
        })
    }
    private func start() {
        selection = []
        ownerFilter = ""
        search = ""
        model.startDownload()
    }
    private func downloadSelected() {
        let ids = Array(selection)
        selection = []
        model.chooseDownloads(ids)
    }
    private func updateSelection(_ ids: [UInt32]) {
        selection.formIntersection(Set(ids))
        if !ownerFilter.isEmpty && !owners.contains(ownerFilter) { ownerFilter = "" }
    }

    var body: some View {
        NavigationStack {
            downloadList
                .navigationTitle("Download Saves")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Close") { dismiss() }.disabled(model.downloading)
                    }
                }
                .confirmationDialog("Finish Data Transfer and reboot PS5?", isPresented: $confirmReboot, titleVisibility: .visible) {
                    Button("Reboot PS5", role: .destructive) { model.endDownload(reboot: true) }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("This sends the desktop protocol's end-session command. The console may restart.")
                }
                .alert("Cancel transfer session?", isPresented: $confirmCancel) {
                    Button("Cancel session", role: .destructive) { model.cancel() }
                    Button("Keep session open", role: .cancel) {}
                } message: {
                    Text("Completed originals are preserved. If the PS5 is still in Data Transfer mode, restart it from the console before reconnecting.")
                }
                .onChange(of: entryIDs) { _, ids in updateSelection(ids) }
        }
        .interactiveDismissDisabled(model.downloading)
        .sheet(item:$accountEditor) { draft in
            AccountEditorView(draft:draft,model:model,allowDownloadSession:true)
        }
        .onChange(of:privacyMode) { _, enabled in
            if enabled {accountEditor=nil}
        }
    }

    private var downloadList: some View {
        List {
            connectionSection
            if model.downloadPhase == "select" || model.downloadPhase == "finish" {
                profileSection
            }
            if model.downloadPhase == "select" {
                filterSection
                saveGroups
                selectionSection
            }
            if model.downloadPhase == "finish" { finishSection }
            if !model.downloadedFiles.isEmpty && !model.downloading {
                Section { Button("Open downloaded saves", action: onSaves) }
            }
        }
    }
    private var connectionSection: some View {
        Section("PS5 download preview") {
            Text(model.localized(privacyMode ? (model.downloading ? "Download session active" : "Download session status hidden") : model.downloadStatus)).textSelection(.enabled)
            if model.downloading && model.downloadPhase != "select" && model.downloadPhase != "finish" {
                ProgressView()
            }
            if !model.downloading {
                Picker("Console hardware ID", selection: $model.transferHardware) {
                    Text("3 (default)").tag(UInt32(3))
                    Text("1").tag(UInt32(1))
                    Text("2").tag(UInt32(2))
                }
                Button("Connect and browse saves", action: start).disabled(!model.canDownload)
                Text("Keep the iPhone unlocked. The PS5 may prompt you to briefly press its power button. This preview does not upload or overwrite any console saves.").font(.caption)
            }
            if model.downloading {
                Button("Cancel session", role: .cancel) { confirmCancel = true }.buttonStyle(.borderless)
            }
        }
    }
    private var profileSection: some View {
        Section {
            if model.downloadProfiles.isEmpty {
                Text("No profiles were returned by this PS5 catalogue.").font(.subheadline).foregroundStyle(.secondary)
            }
            ForEach(Array(model.downloadProfiles.enumerated()),id:\.element.id) { index,profile in
                VStack(alignment:.leading,spacing:8) {
                    HStack {
                        VStack(alignment:.leading,spacing:4) {
                            Text(privacyMode ? "User \(index+1)" : profile.name).font(.headline)
                            if privacyMode {
                                Text("Account ID hidden").font(.caption).foregroundStyle(.secondary)
                            } else if let id=profile.accountID {
                                Text(id).font(.system(.subheadline,design:.monospaced)).textSelection(.enabled)
                            } else {
                                Text("Account ID unavailable").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        if !privacyMode,let id=profile.accountID {
                            Button {
                                UIPasteboard.general.setItems([[UTType.plainText.identifier:id]],options:[.localOnly:true])
                            } label: {
                                Image(systemName:"doc.on.doc")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Copy Account ID")
                        }
                    }
                    if !privacyMode,let id=profile.accountID {
                        if let existing=model.psnAccounts.accounts.first(where:{$0.accountID==id}) {
                            Label("Saved as \(existing.name)",systemImage:"checkmark.circle.fill")
                                .font(.caption).foregroundStyle(.green)
                        } else {
                            Button {
                                accountEditor=AccountDraft(name:String(profile.name.prefix(80)),accountID:id)
                            } label: {
                                Label("Add to profile",systemImage:"person.crop.circle.badge.plus")
                            }
                            .buttonStyle(.borderless)
                        }
                    }
                }
            }
        } header: {
            Text("PSN Profiles")
        } footer: {
            if !privacyMode {
                if model.downloadProfiles.contains(where:{$0.accountID==nil}) || model.downloadProfiles.isEmpty {
                    Text("If an Account ID is unavailable, browse again with that profile signed in on the PS5, or decrypt one of its saves to read its Account ID.")
                } else {
                    Text("Account IDs are shown in the format used by GarlicTransfer for Encrypt and Resign.")
                }
            }
        }
    }
    private var filterSection: some View {
        Section("Find saves") {
            Picker("Console user", selection: $ownerFilter) {
                Text("All users").tag("")
                ForEach(owners, id: \.self) { owner in
                    Text(privacyMode ? "User \((owners.firstIndex(of:owner) ?? 0)+1)" : ownerName(owner) + " · " + owner).tag(owner)
                }
            }
            TextField("Search game, PPSA or user",text:$search)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            if visible.isEmpty {
                Text("No matching or remaining PS5 save entries.").foregroundStyle(.secondary)
            }
            Button("Select all visible supported saves") {
                let ids = visible.filter { $0.size <= 512 * 1024 * 1024 }.map(\.id)
                selection.formUnion(ids)
            }.disabled(visible.isEmpty)
            if !selection.isEmpty { Button("Clear selection") { selection = [] } }
        }
    }
    private var saveGroups: some View {
        ForEach(visibleOwners, id: \.self) { owner in
            ownerSection(owner)
        }
    }
    private func ownerSection(_ owner: String) -> some View {
        Section {
            ForEach(entries(for: owner)) { entry in
                DownloadSaveRow(entry: entry, selected: selectionBinding(entry.id))
            }
        } header: {
            VStack(alignment:.leading,spacing:3) {
                Text(privacyMode ? "User \((owners.firstIndex(of:owner) ?? 0)+1)" : ownerName(owner) + " · " + owner)
                let total=entries(for:owner).reduce(0.0){$0+Double(max(0,$1.size))}
                Text("\(entries(for:owner).count) games · \(ByteCountFormatter.string(fromByteCount:Int64(min(total,Double(Int64.max/2))),countStyle:.binary)) visible").font(.caption)
            }
        }
    }
    private var selectionSection: some View {
        Section("Download session") {
            Button("Download \(selection.count) selected", action: downloadSelected).disabled(selection.isEmpty)
            if !selection.isEmpty {
                Text("Selected size: "+ByteCountFormatter.string(fromByteCount:Int64(selectedBytes),countStyle:.binary)).font(.caption).foregroundStyle(.secondary)
            }
            Text("Select saves across different users. You can download more without reopening the connection.").font(.caption)
            Button("Finish and reboot PS5") { confirmReboot = true }
        }
    }
    private var finishSection: some View {
        Section("Finish session") {
            Button("Finish and reboot PS5") { confirmReboot = true }
        }
    }
}

@MainActor private struct DownloadSaveRow: View {
    let entry: ConsoleSaveEntry
    @Binding var selected: Bool
    private var details: String {
        let mib = Double(entry.size) / 1048576.0
        let size = mib.formatted(.number.precision(.fractionLength(1)))
        return entry.titleID + " · " + size + " MiB"
    }
    var body: some View {
        Toggle(isOn: $selected) {
            VStack(alignment: .leading, spacing: 4) {
                Text(entry.title).font(.headline)
                Text(details).font(.caption).foregroundStyle(.secondary)
            }
        }
        .disabled(entry.size > 512 * 1024 * 1024)
    }
}
