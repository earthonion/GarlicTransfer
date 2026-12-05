import SwiftUI
import Foundation
import UniformTypeIdentifiers
import GarlicCore

@MainActor struct RegionView:View {
    @AppStorage("privacyMode") private var privacyMode=false
    @ObservedObject var model:Model
    let onQueued:()->Void
    @Environment(\.dismiss) private var dismiss
    @State private var source:UUID?
    @State private var account:UUID?
    @State private var initializedAccount=false
    @State private var manual=""
    @State private var title=""
    @State private var keystone:Data?
    @State private var keystoneName=""
    @State private var importing=false
    @State private var error=""
    private var target:String {model.psnAccounts.accounts.first{$0.id==account}?.accountID ?? manual.trimmingCharacters(in:.whitespacesAndNewlines).lowercased()}
    private var normalized:String {title.trimmingCharacters(in:.whitespacesAndNewlines).uppercased()}
    private var candidates:[Item] {model.items.filter{$0.operation == .decrypt && $0.phase=="done"}}
    private var ready:Bool {source != nil && SaveOwner.validTitle(normalized) && keystone != nil && AccountID.valid(target) && !model.busy}
    var body:some View {
        NavigationStack {
            Form {
                Section("Decrypted source") {
                    Picker("Save",selection:$source) {
                        Text("Choose a decrypted result").tag(nil as UUID?)
                        ForEach(candidates) {item in Text(item.filename).tag(Optional(item.id))}
                    }
                    if candidates.isEmpty {Text("Decrypt a save first.")}
                }
                Section("Destination region") {
                    DestinationTitleField(model:model,title:$title)
                    Button("Choose destination keystone") {importing=true}
                    if let keystone {Text("\(keystoneName) · \(keystone.count) bytes")}
                    Text("Use the destination region's own 96- or 1024-byte PS5 keystone. Compatibility is game-dependent.").font(.caption)
                }
                Section("Target account") {
                    Picker("Account",selection:$account) {
                        Text("Enter manually").tag(nil as UUID?)
                        ForEach(model.psnAccounts.accounts) {a in Text(model.privacyAccountName(a,enabled:privacyMode)).tag(Optional(a.id))}
                    }
                    if account==nil {PrivacyTextField("16-character Account ID",text:limitedAccountIDBinding($manual)).textInputAutocapitalization(.never).autocorrectionDisabled()}
                }
                Section {
                    Button("Queue ReRegion encryption") {
                        guard let source,let keystone else{return}
                        model.operation = .encrypt
                        model.queueHandoff([source],operation:.encrypt,target:target,region:normalized,keystone:keystone)
                        onQueued()
                    }.disabled(!ready)
                    Text("Creates a separate prepared archive and queues normal encryption. Original files are unchanged. ReRegion is experimental.").font(.caption)
                    if !error.isEmpty {Text((privacyMode ? "Hidden in Privacy mode" : error)).foregroundStyle(.orange)}
                }
            }
            .navigationTitle("ReRegion")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar{ToolbarItem(placement:.cancellationAction){Button("Close"){dismiss()}}}
            .fileImporter(isPresented:$importing,allowedContentTypes:[.item],allowsMultipleSelection:false){result in
                do {
                    guard let url=try result.get().first else {return}
                    let access=url.startAccessingSecurityScopedResource()
                    defer{if access{url.stopAccessingSecurityScopedResource()}}
                    guard let size=try url.resourceValues(forKeys:[URLResourceKey.fileSizeKey]).fileSize,[96,1024].contains(size) else{throw WorkerError.invalid("Choose a 96- or 1024-byte keystone")}
                    let bytes=try Data(contentsOf:url)
                    guard bytes.count==size else{throw WorkerError.invalid("Keystone changed")}
                    keystone=bytes;keystoneName=url.lastPathComponent;error=""
                } catch {keystone=nil;self.error=error.localizedDescription}
            }
        }
        .onAppear {
            if !initializedAccount {
                account=model.psnAccounts.selectedID
                initializedAccount=true
            }
        }
    }
}
@MainActor struct UploadReviewView:View {
    @AppStorage("privacyMode") private var privacyMode=false
    @ObservedObject var model:Model
    @Environment(\.dismiss) private var dismiss
    private var candidates:[Item] {model.items.filter{$0.phase=="done" && $0.operation != .decrypt}}
    @State private var selected:Set<UUID>=[]
    @State private var initializedSelection=false
    private var candidateIDs:Set<UUID> {Set(candidates.map(\.id))}
    @State private var ps5Error=""
    @State private var destinationTitle=""

    var body:some View {
        NavigationStack {
            List {
                Section {
                    Label(model.uploadConsolePaired ? "Pairing approval saved" : "Pairing required",systemImage:model.uploadConsolePaired ? "checkmark.circle.fill" : "exclamationmark.circle")
                        .foregroundStyle(model.uploadConsolePaired ? Color.green : Color.secondary)
                        .font(.subheadline)
                }
                Section("Ready results") {
                    if candidates.isEmpty {Text("Encrypt or resign a save first.")}
                    Button(selected==candidateIDs ? "Deselect all" : "Select all") {
                        selected=selected==candidateIDs ? [] : candidateIDs
                    }.disabled(model.busy || candidates.isEmpty)
                    if !selected.isEmpty {
                        Text("\(selected.count) of \(candidates.count) saves selected").font(.caption).foregroundStyle(.secondary)
                    }
                    ForEach(candidates) {item in
                        VStack(alignment:.leading,spacing:5) {
                            Toggle(item.filename,isOn:Binding(get:{selected.contains(item.id)},set:{if $0 {selected.insert(item.id)} else {selected.remove(item.id)}})).disabled(model.busy)
                            if let region=item.targetTitleID {Text("Destination: \(region)").font(.caption)}
                            if let url=model.resultURL(item) {ShareLink(item:url){Label("Export ZIP",systemImage:"square.and.arrow.up")}}
                        }
                    }
                }
                Section("Destination") {
                    DestinationTitleField(model:model,title:$destinationTitle)
                }
                Section("Transfer to PS5") {
                    if !model.uploading {
                        if model.canStartUpload(selected) {
                            Label("Ready to transfer",systemImage:"checkmark.circle.fill").foregroundStyle(.green)
                        } else {
                            ForEach(model.uploadBlockers(selected),id:\.self){reason in
                                Label((privacyMode ? "Transfer requirement not met. Disable Privacy Mode for details." : reason),systemImage:"exclamationmark.circle").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    Text("Matching console saves will be replaced. Verify the destination and account, and keep original backups.").font(.caption).foregroundStyle(.secondary)
                    Button("Start transfer to PS5"){model.startUpload(selected,destinationTitle:destinationTitle)}
                        .disabled(!model.canStartUpload(selected) || (!destinationTitle.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && !SaveOwner.validTitle(destinationTitle.trimmingCharacters(in:.whitespacesAndNewlines).uppercased())))
                    if !model.uploading {
                        Text((privacyMode ? "Hidden in Privacy mode" : model.uploadStatus)).font(.caption).textSelection(.enabled)
                        DisclosureGroup("Report PS5 error") {
                            PrivacyTextField("PS5 error code (optional)",text:$ps5Error).textInputAutocapitalization(.characters).autocorrectionDisabled()
                            Button("Add error to log"){model.noteUploadConsoleError(ps5Error);ps5Error=""}.disabled(ps5Error.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                        }
                    }
                }

            }
            .navigationTitle("Upload Saves")
            .toolbar{ToolbarItem(placement:.cancellationAction){Button("Close"){dismiss()}.disabled(model.uploading)}}
            .interactiveDismissDisabled(model.uploading)
            .safeAreaInset(edge:.bottom,spacing:0) {
                if model.uploading || !model.uploadLogs.isEmpty {
                    CompactUploadLog(model:model)
                }
            }
        }
        // The review session belongs to the entire navigation stack, not
        // its root list. Pushing the game picker must not reset the draft
        // or re-enable automatic PS5 discovery.
        .onAppear {
            model.setUploadReviewActive(true)
            if !initializedSelection {
                selected=model.lastUploadSelection.intersection(candidateIDs)
                initializedSelection=true
            }
        }
        .onDisappear {model.setUploadReviewActive(false)}
        .onChange(of:candidateIDs) {_,ids in selected.formIntersection(ids)}
    }
}

@MainActor private struct CompactUploadLog:View {
    @AppStorage("privacyMode") private var privacyMode=false
    @ObservedObject var model:Model
    private var recent:[ReportLine] {Array(model.uploadLogs.suffix(40))}
    var body:some View {
        VStack(alignment:.leading,spacing:6) {
            HStack(spacing:8) {
                if model.uploading {ProgressView().controlSize(.small)}
                Label(model.uploading ? "Transfer in progress" : "Upload log",systemImage:"terminal")
                    .font(.caption.weight(.semibold))
                Spacer()
                ShareLink(item:privacyMode ? "Activity log hidden in Privacy Mode." : model.uploadReport){Image(systemName:"square.and.arrow.up").font(.subheadline)}
                    .accessibilityLabel("Share full upload log")
            }
            ScrollViewReader {proxy in
                ScrollView {
                    LazyVStack(alignment:.leading,spacing:4) {
                        if recent.isEmpty {Text((privacyMode ? "Hidden in Privacy mode" : model.uploadStatus)).font(.caption2)}
                        ForEach(recent){line in
                            Text((privacyMode ? "Activity log hidden in Privacy Mode." : line.message)).font(.system(.caption2,design:.monospaced))
                                .foregroundStyle(line.message.contains("ERROR") ? Color.red : Color.primary)
                                .textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
                        }
                        Color.clear.frame(height:1).id("compact-upload-end")
                    }.padding(6)
                }
                .frame(height:82)
                .background(.quaternary.opacity(0.5),in:RoundedRectangle(cornerRadius:8))
                .onAppear{proxy.scrollTo("compact-upload-end",anchor:.bottom)}
                .onChange(of:model.uploadLogs.last?.id){_,_ in proxy.scrollTo("compact-upload-end",anchor:.bottom)}
            }
            if model.uploading {
                HStack {
                    Button("Continue"){model.confirmUploadPower()}
                        .buttonStyle(.borderedProminent)
                        .disabled(!model.uploadNeedsPower)
                        .accessibilityHint("Manual fallback for automatic source power confirmation")
                    Spacer()
                    Button("Stop transfer",role:.destructive){model.cancel()}.buttonStyle(.bordered)
                }.font(.caption)
            }
        }
        .padding(.horizontal,16).padding(.vertical,8)
        .frame(maxWidth:.infinity,alignment:.leading)
        .background(.regularMaterial)
    }
}
