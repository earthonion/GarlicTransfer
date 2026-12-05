import Foundation

public enum GameCoverIndex {
    public static func trustedURL(_ raw:String)->URL? {
        guard let url=URL(string:raw),url.scheme=="https",url.host?.lowercased()=="image.api.playstation.com",
              url.user==nil,url.password==nil,url.fragment==nil,
              url.port==nil || url.port==443,
              url.path.hasPrefix("/vulcan/") else{return nil}
        return url
    }
    public static func decode(_ data:Data)->[String:URL] {
        guard data.count<=4*1024*1024,
              let values=try? JSONDecoder().decode([String:String].self,from:data) else{return [:]}
        var result:[String:URL]=[:]
        for (id,value) in values {
            guard let key=SaveGameGrouping.titleID(id),key==id,let url=trustedURL(value) else{continue}
            result[key]=url
        }
        return result
    }
}
