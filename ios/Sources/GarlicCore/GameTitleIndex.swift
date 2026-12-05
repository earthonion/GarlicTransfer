import Foundation

public struct GameTitleIndex: Sendable {
    private let names:[String:String]
    public init(tsv:String) {
        var result:[String:String]=[:]
        for line in tsv.split(whereSeparator:\.isNewline) {
            let fields=line.split(separator:"\t",maxSplits:1,omittingEmptySubsequences:false)
            guard fields.count==2 else {continue}
            let key=String(fields[0]).uppercased(),name=String(fields[1]).trimmingCharacters(in:.whitespacesAndNewlines)
            guard key.range(of:"^PPSA[0-9]{5}$",options:.regularExpression) != nil,!name.isEmpty else {continue}
            result[key]=name
        }
        names=result
    }
    public func name(for titleID:String)->String? {names[titleID.uppercased()]}
    public func matches(query:String,values:[String])->Bool {
        let terms=query.split(whereSeparator:\.isWhitespace)
        let haystack=values.joined(separator:" ")
        return terms.allSatisfy{haystack.range(of:String($0),options:[.caseInsensitive,.diacriticInsensitive]) != nil}
    }
}
