import SwiftUI
import GarlicCore

@MainActor struct DestinationTitleField:View {
    @ObservedObject var model:Model
    @Binding var title:String
    private var normalized:String {title.trimmingCharacters(in:.whitespacesAndNewlines).uppercased()}
    var body:some View {
        TextField("Title ID (PPSA12345)",text:$title)
            .textInputAutocapitalization(.characters).autocorrectionDisabled()
            .disabled(model.busy)
        if SaveOwner.validTitle(normalized) {
            Text(GameTitles.name(normalized)+" ("+normalized+")")
                .font(.caption).foregroundStyle(.secondary)
        } else if !normalized.isEmpty {
            Text("Use PPSA followed by five digits.").font(.caption).foregroundStyle(.orange)
        }
        NavigationLink {
            DestinationGamePicker(title:$title,console:model.destinationConsoleTitles,downloaded:model.destinationDownloadedTitles)
        } label:{
            Label("Choose from PS5 games",systemImage:"gamecontroller")
        }.disabled(model.busy)
    }
}

@MainActor private struct DestinationGamePicker:View {
    @Binding var title:String
    let console:[String]
    let downloaded:[String]
    @Environment(\.dismiss) private var dismiss
    @State private var search=""
    private var visibleConsole:[String] {DestinationTitles.matching(console,query:search,index:GameTitles.index)}
    private var visibleDownloaded:[String] {
        DestinationTitles.matching(DestinationTitles.localOnly(console:console,downloaded:downloaded),query:search,index:GameTitles.index)
    }
    var body:some View {
        List {
            if !visibleConsole.isEmpty {
                Section("Last browsed PS5 save list") {
                    ForEach(visibleConsole,id:\.self){id in gameRow(id)}
                }
            }
            if !visibleDownloaded.isEmpty {
                Section("Downloaded PS5 originals") {
                    ForEach(visibleDownloaded,id:\.self){id in gameRow(id)}
                }
            }
            if visibleConsole.isEmpty && visibleDownloaded.isEmpty {
                Section {
                    Text(console.isEmpty && downloaded.isEmpty ? "Browse PS5 to iPhone once to populate this list, or enter a Title ID manually." : "No matching games.").foregroundStyle(.secondary)
                }
            }
            Section {
                Text("This is a saved list of games with PS5 saves, not a live list of installed games. Verify the destination region and account before transferring.").font(.caption).foregroundStyle(.secondary)
            }
        }.navigationTitle("Destination game")
            .navigationBarTitleDisplayMode(.inline)
            .privacySearchable(text:$search,prompt:"Game name or PPSA ID")
    }
    private func gameRow(_ id:String)->some View {
        Button {
            title=id
            dismiss()
        } label:{
            HStack {
                VStack(alignment:.leading,spacing:4) {
                    Text(GameTitles.name(id)).foregroundStyle(.primary)
                    Text(id).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                Spacer()
                if title.trimmingCharacters(in:.whitespacesAndNewlines).uppercased()==id {
                    Image(systemName:"checkmark").foregroundStyle(Color.accentColor)
                }
            }.contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}
