import SwiftUI
import Foundation

/// Local bundled documents remain available offline and before upstream merge.
struct LegalDocumentView:View {
    let document:String
    let title:String

    private enum Block {
        case heading(String,Int)
        case paragraph(String)
        case bullet(String)
        case licenseParagraph(String)
        case licenseExample(String)
    }

    private var contents:String? {
        guard let url=Bundle.main.url(forResource:document,withExtension:["LICENSE","OFL-Rajdhani"].contains(document) ? "txt" : "md"),
              let data=try? Data(contentsOf:url),data.count<=512*1024 else{return nil}
        return String(data:data,encoding:.utf8)
    }

    // The bundled Markdown uses headings, paragraphs, bullets and inline links.
    // Keep block formatting native so Dynamic Type and VoiceOver work offline.
    private func markdownBlocks(_ source:String)->[Block] {
        var blocks:[Block]=[]
        var pending:[String]=[]
        func flush() {
            if !pending.isEmpty {
                blocks.append(.paragraph(pending.joined(separator:" ")))
                pending.removeAll()
            }
        }
        for raw in source.components(separatedBy:.newlines) {
            let line=raw.trimmingCharacters(in:.whitespaces)
            if line.isEmpty {flush();continue}
            let level=line.prefix(while:{$0=="#"}).count
            if (1...6).contains(level),line.dropFirst(level).first==" " {
                flush()
                let heading=String(line.dropFirst(level+1))
                blocks.append(.heading(heading,level))
            } else if line.hasPrefix("- ") || line.hasPrefix("* ") {
                flush()
                blocks.append(.bullet(String(line.dropFirst(2))))
            } else {
                pending.append(line)
            }
        }
        flush()
        return blocks
    }

    // GPL is plain text, not Markdown. Reflow line wrapping for small screens
    // without changing the bundled license or interpreting its example syntax.
    private func licenseBlocks(_ source:String)->[Block] {
        let sections=source.replacingOccurrences(of:"\r\n",with:"\n").components(separatedBy:"\n\n")
        let headings:Set<String>=["Preamble","TERMS AND CONDITIONS","END OF TERMS AND CONDITIONS","How to Apply These Terms to Your New Programs"]
        return sections.compactMap { section in
            let lines=section.components(separatedBy:.newlines)
                .map{$0.trimmingCharacters(in:.whitespaces)}
                .filter{!$0.isEmpty}
            guard let first=lines.first else{return nil}
            if first=="GNU GENERAL PUBLIC LICENSE" {
                return .heading(lines.joined(separator:"\n"),1)
            }
            if lines.count==1 && (headings.contains(first) || first.range(of:"^[0-9]+\\. ",options:.regularExpression) != nil) {
                return .heading(first,2)
            }
            // The official GPL uses four-space indents for example notices.
            // Preserve their line breaks and internal spaces instead of treating
            // them as prose. The source license is never modified.
            let originalLines=section.components(separatedBy:.newlines).filter{!$0.trimmingCharacters(in:.whitespaces).isEmpty}
            if originalLines.allSatisfy({$0.hasPrefix("    ")}) {
                return .licenseExample(originalLines.map{String($0.dropFirst(4))}.joined(separator:"\n"))
            }
            if first.hasPrefix("Copyright (C)"),lines.count>1 {
                return .licenseParagraph(first+"\n"+lines.dropFirst().joined(separator:" "))
            }
            return .licenseParagraph(lines.joined(separator:" "))
        }
    }

    private func inline(_ value:String)->Text {
        // Relative references in the bundled policies point to repository documents.
        let base=URL(string:"https://github.com/earthonion/GarlicTransfer/blob/main/ios/")
        if let attributed=try? AttributedString(markdown:value,options:.init(interpretedSyntax:.inlineOnlyPreservingWhitespace),baseURL:base) {
            return Text(attributed)
        }
        return Text(verbatim:value)
    }

    @ViewBuilder private func blockView(_ block:Block)->some View {
        switch block {
        case .heading(let value,let level):
            Group {
                if document=="LICENSE" {Text(verbatim:value)}
                else {inline(value)}
            }
            .font(level==1 ? .title.weight(.bold) : .title3.weight(.semibold))
            .accessibilityAddTraits(.isHeader)
            .padding(.top,8)
            .padding(.bottom,2)
        case .paragraph(let value):
            inline(value).font(.body).lineSpacing(4)
        case .bullet(let value):
            HStack(alignment:.firstTextBaseline,spacing:10) {
                Text(verbatim:"•").font(.body.weight(.semibold)).foregroundStyle(.secondary)
                    .accessibilityHidden(true)
                inline(value).font(.body).lineSpacing(4)
                    .frame(maxWidth:.infinity,alignment:.leading)
            }
        case .licenseParagraph(let value):
            Text(verbatim:value).font(.body).lineSpacing(4)
        case .licenseExample(let value):
            Text(verbatim:value).font(.system(.body,design:.monospaced)).lineSpacing(3)
                .padding(12)
                .frame(maxWidth:.infinity,alignment:.leading)
                .background(Color(uiColor:.secondarySystemBackground),in:RoundedRectangle(cornerRadius:10))
        }
    }

    var body:some View {
        ScrollView {
            LazyVStack(alignment:.leading,spacing:14) {
                Text("Full document (English)").font(.caption).foregroundStyle(.secondary)
                if let contents,document=="OFL-Rajdhani" {
                    Text(verbatim:contents).font(.body).lineSpacing(3)
                        .foregroundStyle(Color(uiColor:.label))
                        .frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled)
                } else if let contents {
                    let blocks=document=="LICENSE" ? licenseBlocks(contents) : markdownBlocks(contents)
                    ForEach(Array(blocks.enumerated()),id:\.offset){_,block in
                        blockView(block)
                            .foregroundStyle(Color(uiColor:.label))
                            .frame(maxWidth:.infinity,alignment:.leading)
                            .textSelection(.enabled)
                    }
                } else {
                    Text("Document unavailable. View the project repository.").font(.body)
                    Link("GarlicTransfer iOS GitHub",destination:URL(string:"https://github.com/earthonion/GarlicTransfer")!)
                }
            }
            .padding(20)
            .padding(.bottom,16)
            .frame(maxWidth:760,alignment:.leading)
            .frame(maxWidth:.infinity,alignment:.center)
        }
        .background(Color(uiColor:.systemBackground))
        .navigationTitle(LocalizedStringKey(title))
        .navigationBarTitleDisplayMode(.inline)
        .tint(Color(uiColor:.link))
    }
}
