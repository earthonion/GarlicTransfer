import SwiftUI
import GarlicCore

/// Select app-owned exported ZIPs without opening the Files document picker.
/// No source files are moved or removed.
struct LocalSaveZIPPicker:View {
    @AppStorage("privacyMode") private var privacyMode=false
    let operation:GarlicCore.Operation
    let onPick:([URL])->Void
    let onCancel:()->Void
    private struct Entry:Identifiable {
        let url:URL
        let folder:String
        let size:Int
        var id:URL {url}
    }
    @State private var entries:[Entry]=[]
    @State private var selection:Set<URL>=[]
    @State private var error:String?
    @State private var finished=false
    var body:some View {
        NavigationStack {
            List {
                if let error {Text((privacyMode ? "Hidden in Privacy mode" : error)).foregroundStyle(.secondary)}
                if entries.isEmpty && error==nil {
                    ContentUnavailableView("No local ZIPs",systemImage:"archivebox",description:Text("Place a ZIP in Files → On My iPhone → GarlicTransfer → Imports or Exports."))
                }
                ForEach(["Exports","Imports"],id:\.self){folder in
                    let files=entries.filter{$0.folder==folder}
                    if !files.isEmpty {
                        Section(folder) {
                            ForEach(files){entry in
                                Button {
                                    if selection.contains(entry.url) {selection.remove(entry.url)}
                                    else {selection.insert(entry.url)}
                                } label:{
                                    HStack {
                                        Image(systemName:selection.contains(entry.url) ? "checkmark.circle.fill" : "circle")
                                        VStack(alignment:.leading,spacing:3) {
                                            Text(entry.url.lastPathComponent).foregroundStyle(.primary)
                                            Text(ByteCountFormatter.string(fromByteCount:Int64(entry.size),countStyle:.file)).font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                }.accessibilityAddTraits(selection.contains(entry.url) ? .isSelected : [])
                            }
                        }
                    }
                }
                if !entries.isEmpty {
                    Section {
                        Button("Select all"){selection=Set(entries.map(\.url))}
                        Button("Deselect all"){selection=[]}
                    }
                }
            }.navigationTitle("Import local ZIPs")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement:.cancellationAction){Button("Cancel"){onCancel()}}
                ToolbarItem(placement:.confirmationAction){
                    Button("Import (\(selection.count))") {
                        guard !finished else{return}
                        finished=true
                        onPick(entries.map(\.url).filter{selection.contains($0)})
                    }.disabled(selection.isEmpty || finished)
                }
            }
            .onAppear(perform:load)
            .refreshable {load()}
        }
    }
    private func load() {
        do {
            let fm=FileManager.default
            let root=fm.urls(for:.documentDirectory,in:.userDomainMask)[0]
            var found:[Entry]=[]
            for folder in ["Exports","Imports"] {
                let directory=root.appendingPathComponent(folder,isDirectory:true)
                try fm.createDirectory(at:directory,withIntermediateDirectories:true)
                let info=try directory.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
                guard info.isDirectory==true,info.isSymbolicLink != true else{continue}
                for url in try fm.contentsOfDirectory(at:directory,includingPropertiesForKeys:[.isRegularFileKey,.isSymbolicLinkKey,.fileSizeKey],options:[.skipsHiddenFiles]) where url.pathExtension.lowercased()=="zip" {
                    let values=try url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey,.fileSizeKey])
                    if values.isRegularFile==true,values.isSymbolicLink != true,let size=values.fileSize,size>0,size<=128*1024*1024 {
                        found.append(Entry(url:url,folder:folder,size:size))
                    }
                }
            }
            entries=found.sorted{$0.url.lastPathComponent.localizedStandardCompare($1.url.lastPathComponent) == .orderedAscending}
            selection.formIntersection(Set(entries.map(\.url)))
            error=nil
        } catch {self.error=error.localizedDescription}
    }
}
