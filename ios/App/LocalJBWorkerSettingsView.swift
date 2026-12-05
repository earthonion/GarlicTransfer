import SwiftUI
import Darwin
import GarlicCore

private enum LocalWorkerProbe {
    static func check(_ ip:String,hostID:String,limit:String)throws->[String] {
        let consoles=try LANDiscovery.scan(manualIP:ip,cachedIP:nil)
        guard let console=consoles.first,console.info.hostID.caseInsensitiveCompare(hostID) == .orderedSame,
              JBFirmware.eligible(console.info.firmware,limit:limit) else {
            throw WorkerError.invalid("The selected PS5 was not rediscovered or is above the firmware limit.")
        }
        let (local,mask)=try LANDiscovery.wifi()
        guard let peer=IPv4DiscoveryScope.parse(ip),IPv4DiscoveryScope.allowed(peer,local:local,mask:mask) else {
            throw WorkerError.invalid("Connect to the same private Wi-Fi network.")
        }
        let fd=try NativePairing.socket(false)
        defer{Darwin.close(fd)}
        try NativePairing.nonblocking(fd)
        var target=NativePairing.address(peer,port:9023)
        let end=Date().addingTimeInterval(5)
        let rc=withUnsafePointer(to:&target){p in p.withMemoryRebound(to:sockaddr.self,capacity:1){Darwin.connect(fd,$0,socklen_t(MemoryLayout<sockaddr_in>.size))}}
        if rc != 0 {
            guard errno==EINPROGRESS else{throw NativePairing.error("Connect local worker")}
            try NativePairing.ready(fd,Int16(POLLOUT),deadline:end)
            var failure:Int32=0
            var size=socklen_t(MemoryLayout<Int32>.size)
            guard getsockopt(fd,SOL_SOCKET,SO_ERROR,&failure,&size)==0 else{throw NativePairing.error("Local worker socket")}
            guard failure==0 else{throw NativePairing.error("Connect local worker",failure)}
        }
        let header=try NativePairing.read(fd,count:4,deadline:end)
        let size=header.reduce(0){($0<<8)|Int($1)}
        guard (1...8192).contains(size) else{throw WorkerError.invalid("Invalid local worker greeting size.")}
        let data=try NativePairing.read(fd,count:size,deadline:end)
        guard let hello=try JSONSerialization.jsonObject(with:data) as? [String:Any],
              hello["type"] as? String=="hello",hello["protocol"] as? String=="garlic-local-v1",
              hello["platform"] as? String=="ps5" else{throw WorkerError.invalid("Incompatible local worker.")}
        return (hello["capabilities"] as? [String] ?? []).map{String($0.prefix(48))}
    }
}

@MainActor struct LocalJBWorkerSettingsView:View {
    @AppStorage("privacyMode") private var privacyMode=false
    @ObservedObject var model:Model
    @AppStorage("maximumJBFirmware") private var limit=JBFirmware.defaultLimit
    @AppStorage("localJBWorkerIP") private var savedIP=""
    @AppStorage("localJBWorkerHostID") private var savedHostID=""
    @AppStorage("localJBWorkerFirmware") private var savedFirmware=""
    @State private var draft=""
    @State private var manualIP=""
    @State private var results:[LocatedConsole]=[]
    @State private var running=false
    @State private var message=""
    @AppStorage("localJBAutoDeploy") private var autoDeploy=true
    @AppStorage("localJBStopAfterWork") private var autoStop=false
    @AppStorage("localJBLoaderPort") private var loaderPort=9021
    private var blocked:Bool {running || !model.canSwitchBackend}
    var body:some View {
        List {
            Section("Maximum JB firmware") {
                TextField("13.60",text:$draft).keyboardType(.decimalPad).disabled(blocked)
                Button("Save firmware limit") {
                    guard let value=JBFirmware.limit(draft) else{message="Enter a version such as 13.60.";return}
                    limit=value.description;draft=limit;message="Firmware limit saved."
                    if !JBFirmware.eligible(savedFirmware,limit:limit){clearSelection()}
                }.disabled(blocked || JBFirmware.limit(draft)==nil || draft==limit)
                Button("Restore default firmware limit"){limit=JBFirmware.defaultLimit;draft=limit;message="Default firmware limit restored.";if !JBFirmware.eligible(savedFirmware,limit:limit){clearSelection()}}.disabled(blocked)
                Text("This is a console eligibility filter, not a guarantee of jailbreak support.").font(.caption).foregroundStyle(.secondary)
            }
            Section("JB PS5") {
                if !savedIP.isEmpty {
                    LabeledContent("Selected console",value:(privacyMode ? model.localized("Hidden in Privacy mode") : savedIP))
                    LabeledContent("Firmware",value:JBFirmware(savedFirmware)?.description ?? "Unknown")
                    Button("Clear selection",role:.destructive){clearSelection();message=""}.disabled(blocked)
                }
                PrivacyTextField("PS5 IPv4 address (optional)",text:$manualIP).keyboardType(.numbersAndPunctuation).textInputAutocapitalization(.never).autocorrectionDisabled().disabled(blocked)
                Button("Locate JB PS5"){scan()}.disabled(blocked)
                ForEach(results){console in
                    Button {
                        savedIP=console.ip;savedHostID=console.info.hostID;savedFirmware=console.info.firmware;message="JB PS5 selected."
                    } label:{
                        HStack {
                            VStack(alignment:.leading){
                                Text(ConsoleInfo.privacyDisplayName(console.info.name,enabled:privacyMode))
                                Text((privacyMode ? "Hidden" : console.ip)+" · "+(JBFirmware(console.info.firmware)?.description ?? "Unknown")).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if savedIP==console.ip && savedHostID==console.info.hostID {Image(systemName:"checkmark")}
                        }
                    }.disabled(blocked || !JBFirmware.eligible(console.info.firmware,limit:limit))
                }
                Text("This selection is independent of your regular transfer PS5.").font(.caption).foregroundStyle(.secondary)
            }
            Section("Local worker") {
                Button("Test worker connection"){test()}.disabled(blocked || savedIP.isEmpty || !JBFirmware.eligible(savedFirmware,limit:limit))
                if running {ProgressView()}
                if !message.isEmpty {Text(model.localized(privacyMode ? "Hidden in Privacy mode" : message)).font(.caption).foregroundStyle(.secondary)}
                Toggle("Automatically deploy helper",isOn:$autoDeploy).disabled(blocked)
                Stepper("Payload port: \(loaderPort)",value:$loaderPort,in:1...65535).disabled(blocked)
                Toggle("Stop app-started helper after work",isOn:$autoStop).disabled(model.busy || running)
                Button("Start local helper"){model.startLocalHelper()}.disabled(model.busy || running || model.localConfig==nil)
                Button("Stop local helper",role:.destructive){model.stopLocalHelper()}.disabled(model.busy || running || model.localConfig==nil)
                Text(model.localized(privacyMode ? "Hidden in Privacy mode" : model.status)).font(.caption).foregroundStyle(.secondary)
                Text("The PS5 must already be jailbroken with a compatible ELF listener. Local save processing is experimental. Only helpers started by the app are stopped automatically.").font(.caption).foregroundStyle(.secondary)
            }
        }.navigationTitle("Local JB Worker - Experimental").onAppear{draft=limit;manualIP=savedIP}
        .onChange(of:savedIP){_,_ in model.localConfigurationChanged()}
        .onChange(of:savedHostID){_,_ in model.localConfigurationChanged()}
        .onChange(of:savedFirmware){_,_ in model.localConfigurationChanged()}
        .onChange(of:limit){_,_ in model.localConfigurationChanged()}
    }
    private func clearSelection(){savedIP="";savedHostID="";savedFirmware=""}
    private func scan(){
        let ip=manualIP.trimmingCharacters(in:.whitespacesAndNewlines)
        let cached=savedIP
        running=true;results=[];message=""
        Task {
            defer{running=false}
            do {
                results=try await Task.detached(priority:.userInitiated){try LANDiscovery.scan(manualIP:ip.isEmpty ? nil : ip,cachedIP:cached.isEmpty ? nil : cached)}.value
                message=results.isEmpty ? "No PS5 found." : (results.contains{JBFirmware.eligible($0.info.firmware,limit:limit)} ? "Choose an eligible console." : "No console is within the firmware limit.")
            } catch{message=error.localizedDescription}
        }
    }
    private func test(){
        let ip=savedIP,host=savedHostID,maximum=limit
        running=true;message=""
        Task {
            defer{running=false}
            do {
                let capabilities=try await Task.detached(priority:.userInitiated){try LocalWorkerProbe.check(ip,hostID:host,limit:maximum)}.value
                message="Compatible helper detected"+(capabilities.isEmpty ? "." : " ("+capabilities.joined(separator:", ")+").")
            } catch{message="Worker test failed: "+error.localizedDescription}
        }
    }
}
