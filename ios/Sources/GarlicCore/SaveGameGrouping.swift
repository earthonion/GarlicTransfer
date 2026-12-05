import Foundation

public struct SaveGameGroup<Entry>:Identifiable {
    public let id:String
    public let title:String
    public let entries:[Entry]
}
public enum SaveGameGrouping {
    public static func titleID(_ raw:String?)->String? {
        guard let raw else{return nil}
        let normalized=raw.uppercased()
        guard normalized.range(of:"^(PPSA|CUSA)[0-9]{5}$",options:.regularExpression) != nil else{return nil}
        return normalized
    }
    /// Explicit destination titles take precedence; otherwise follow the
    /// source-result chain back to the downloaded original. Never guess
    /// a title from a filename. Cyclic or missing ancestry is unresolved.
    public static func resolve<ID:Hashable>(_ start:ID,target:(ID)->String?,parent:(ID)->ID?,original:(ID)->String?)->String? {
        var current=start,seen=Set<ID>()
        while seen.insert(current).inserted {
            if let title=titleID(target(current)) ?? titleID(original(current)){return title}
            guard let next=parent(current) else{return nil}
            current=next
        }
        return nil
    }
    public static func groups<Entry>(_ entries:[Entry],key:(Entry)->String,title:(String)->String,date:(Entry)->Date?,search:String="",values:(Entry)->[String])->[SaveGameGroup<Entry>] {
        let terms=search.split(whereSeparator:\.isWhitespace)
        let filtered=entries.filter { entry in
            let id=key(entry)
            let text=([title(id),id]+values(entry)).joined(separator:" ")
            return terms.allSatisfy{text.range(of:String($0),options:[.caseInsensitive,.diacriticInsensitive]) != nil}
        }
        let grouped=Dictionary(grouping:filtered,by:key)
        var groups:[SaveGameGroup<Entry>]=[]
        for (id,values) in grouped {
            var dated:[(index:Int,entry:Entry,date:Date)]=[]
            for (index,entry) in values.enumerated() {
                dated.append((index:index,entry:entry,date:date(entry) ?? .distantPast))
            }
            dated.sort { lhs,rhs in
                if lhs.date==rhs.date{return lhs.index>rhs.index}
                return lhs.date>rhs.date
            }
            let sorted:[Entry]=dated.map{$0.entry}
            groups.append(SaveGameGroup(id:id,title:title(id),entries:sorted))
        }
        groups.sort { lhs,rhs in
            let order=lhs.title.localizedStandardCompare(rhs.title)
            return order == .orderedSame ? lhs.id<rhs.id : order == .orderedAscending
        }
        return groups
    }
}
