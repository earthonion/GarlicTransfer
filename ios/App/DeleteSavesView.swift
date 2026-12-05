import SwiftUI
import GarlicCore

@MainActor struct DeleteSavesView:View {
    @AppStorage("privacyMode") private var privacyMode=false
    @ObservedObject var model:Model
    private struct DeletionRequest:Identifiable {
        let id=UUID()
        let ids:Set<UUID>
        let all:Bool
    }
    @State private var request:DeletionRequest?
    @State private var selected:Set<UUID>=[]
    @State private var selecting=false
    @State private var search=""
    @State private var deletionStatus=""
    private func matches(_ name:String)->Bool {
        let query=search.trimmingCharacters(in:.whitespacesAndNewlines)
        return query.isEmpty || name.localizedCaseInsensitiveContains(query)
    }
    private var originals:[DownloadedFile] {model.downloadedFiles.filter{matches($0.gameName+" "+$0.title+" "+$0.name)}}
    private var completed:[Item] {model.items.filter{$0.phase=="done" && matches($0.filename)}}
    private var visibleIDs:Set<UUID> {Set(originals.map(\.id)).union(completed.map(\.id))}
    private var allIDs:Set<UUID> {model.deletableSaveIDs}
    private var validSelection:Set<UUID> {selected.intersection(allIDs)}
    var body:some View {
        List {
            Section {
                Text("Delete private local saves and their linked results. Files app copies and PS5 saves are kept.").font(.caption).foregroundStyle(.secondary)
                if !deletionStatus.isEmpty {Text(model.localized(privacyMode ? "Hidden in Privacy mode" : deletionStatus)).font(.caption).textSelection(.enabled)}
                if !model.canManageSaves {Text("Wait for active work to finish or check queue availability before deleting.").font(.caption).foregroundStyle(.secondary)}
                if selecting {
                    Text("\(validSelection.count) selected").font(.subheadline.weight(.semibold))
                    Button(visibleIDs.isSubset(of:validSelection) ? "Deselect visible" : "Select all visible") {
                        if visibleIDs.isSubset(of:validSelection) {selected.subtract(visibleIDs)} else {selected.formUnion(visibleIDs)}
                    }.disabled(visibleIDs.isEmpty || !model.canManageSaves)
                    Button("Delete selected (\(validSelection.count))",role:.destructive) {
                        request=DeletionRequest(ids:validSelection,all:false)
                    }.disabled(validSelection.isEmpty || !model.canManageSaves)
                }
                Button(role:.destructive) {request=DeletionRequest(ids:allIDs,all:true)} label:{
                    Label("Delete All Saves (\(allIDs.count))",systemImage:"trash").foregroundStyle(Color.red)
                }.disabled(allIDs.isEmpty || !model.canManageSaves)
                Text("Delete All includes every downloaded original and completed result, even those hidden by search. Unlinked unfinished jobs are kept.").font(.caption).foregroundStyle(.secondary)
            }
            if originals.isEmpty && completed.isEmpty {
                Section {Text("No matching local saves.").foregroundStyle(.secondary)}
            }
            if !originals.isEmpty {
                Section("Downloaded originals") {
                    ForEach(originals){file in
                        row(id:file.id,title:file.gameName,detail:file.title+" · "+file.name)
                    }
                }
            }
            ForEach(GarlicCore.Operation.allCases,id:\.self){operation in
                let results=completed.filter{$0.operation==operation}
                if !results.isEmpty {
                    Section(operation.rawValue.capitalized+" results") {
                        ForEach(results){item in
                            row(id:item.id,title:item.filename,detail:nil)
                        }
                    }
                }
            }
        }
        .privacySearchable(text:$search,prompt:"Find a local save")
        .navigationTitle("Delete Saves")
        .toolbar {
            ToolbarItem(placement:.topBarTrailing) {
                Button(selecting ? "Done" : "Select") {
                    selecting.toggle()
                    if !selecting {selected=[]}
                }.disabled(!selecting && (allIDs.isEmpty || !model.canManageSaves))
            }
        }
        .onChange(of:allIDs){_,ids in selected.formIntersection(ids)}
        .confirmationDialog(request?.all == true ? "Delete all local saves?" : "Delete selected saves?",isPresented:Binding(get:{request != nil},set:{if !$0 {request=nil}}),titleVisibility:.visible,presenting:request) { chosen in
            Button(chosen.all ? "Delete All Saves" : "Delete saves and linked results",role:.destructive){
                model.deleteLocalSaves(chosen.ids)
                deletionStatus=model.status
                selected.formIntersection(model.deletableSaveIDs)
                request=nil
            }
            Button("Cancel",role:.cancel){request=nil}
        } message: {chosen in
            Text(model.deletionDescription(chosen.ids))
        }
    }
    private func row(id:UUID,title:String,detail:String?)->some View {
        HStack {
            if selecting {
                Button {
                    if selected.contains(id) {selected.remove(id)} else {selected.insert(id)}
                } label:{
                    HStack(alignment:.center,spacing:12) {
                        Image(systemName:selected.contains(id) ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(selected.contains(id) ? Color.accentColor : Color.secondary)
                        rowText(id:id,title:title,detail:detail)
                        Spacer()
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(!model.canDeleteSave(id))
                    .accessibilityAddTraits(selected.contains(id) ? .isSelected : [])
            } else {
                rowText(id:id,title:title,detail:detail)
                Spacer()
                Button(role:.destructive){request=DeletionRequest(ids:[id],all:false)} label:{
                    Image(systemName:"trash").foregroundStyle(Color.red)
                }.buttonStyle(.borderless).disabled(!model.canDeleteSave(id))
                    .accessibilityLabel("Delete "+title)
            }
        }
    }
    private func rowText(id:UUID,title:String,detail:String?)->some View {
        VStack(alignment:.leading,spacing:4) {
            Text(title).font(.subheadline.weight(.medium))
            if let detail {Text(detail).font(.caption).foregroundStyle(.secondary)}
            let count=model.linkedSaveIDs(id).count
            if count>0 {Text("\(count) linked result(s) or jobs").font(.caption).foregroundStyle(.secondary)}
        }
    }
}
