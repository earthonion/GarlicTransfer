import Foundation

/// Native subset of the GarlicTransfer desktop skin manifest.
public struct SkinDefinition:Codable,Equatable,Sendable {
    public let version:Int
    public let name:String
    public let mode:String
    public let background:UInt32
    public let card:UInt32
    public let accent:UInt32
    public let mascot:String?
    public let brandLogo:String?
    public let adjusted:Bool
    public let desktopLayout:Bool
    /// Recognize the desktop EBT palette for our bundled native layout.
    /// This is computed so previously imported skins need no migration.
    public var usesNativeEBTLayout:Bool {
        version==2 && desktopLayout && mode=="dark" &&
        name.caseInsensitiveCompare("EBT") == .orderedSame &&
        background==0x0b0904 && card==0x151006 && accent==0xe6bc53
    }
    private struct Manifest:Decodable {
        let version:Int
        let name:String
        let mode:String?
        let mascot:String?
        struct Brand:Decodable {let logo:String?}
        let brand:Brand?
        let colors:[String:String]?
        let layout:String?
        let stylesheet:String?
    }
    public init(json:Data)throws {
        guard json.count<=65536 else{throw WorkerError.invalid("Skin manifest exceeds 64 KiB.")}
        let raw=try JSONDecoder().decode(Manifest.self,from:json)
        let name=raw.name.trimmingCharacters(in:.whitespacesAndNewlines)
        let mode=raw.mode ?? "dark"
        guard [1,2].contains(raw.version),!name.isEmpty,name.count<=40,
              !name.unicodeScalars.contains(where:{CharacterSet.controlCharacters.contains($0)}),
              ["light","dark"].contains(mode) else{throw WorkerError.invalid("Skin needs version 1 or 2, a name up to 40 characters and light or dark mode.")}
        if let mascot=raw.mascot {
            guard !mascot.isEmpty,mascot.utf8.count<=255,!mascot.contains("/"),!mascot.contains("\\"),!mascot.contains(":"),!mascot.contains("\0"),mascot.lowercased().hasSuffix(".png") else {
                throw WorkerError.invalid("Skin mascot must be a PNG filename inside its folder.")
            }
        }
        // Desktop brand artwork can be a relative PNG or SVG asset. Never
        // resolve URLs or paths outside the imported skin directory.
        let logo=raw.brand?.logo
        if let logo {
            let parts=logo.split(separator:"/",omittingEmptySubsequences:false)
            guard logo.utf8.count<=1024,!logo.contains("\\"),!logo.contains(":"),
                  !logo.unicodeScalars.contains(where:{CharacterSet.controlCharacters.contains($0)}),
                  parts.allSatisfy({!$0.isEmpty && $0 != "." && $0 != ".." && $0.utf8.count<=255}) else {
                throw WorkerError.invalid("Skin brand logo must be a relative asset path.")
            }
        }
        let colors=raw.colors ?? [:]
        func parse(_ value:String)throws->UInt32 {
            guard value.utf8.count==7,value.hasPrefix("#"),
                  value.dropFirst().utf8.allSatisfy({(48...57).contains($0)||(65...70).contains($0)||(97...102).contains($0)}),
                  let n=UInt32(value.dropFirst(),radix:16) else{throw WorkerError.invalid("Skin colors must use #RRGGBB.")}
            return n
        }
        func pick(_ keys:[String],_ fallback:UInt32)throws->UInt32 {
            for key in keys {if let value=colors[key] {return try parse(value)}}
            return fallback
        }
        let light=mode=="light"
        let defaultBG:UInt32=light ? 0xfafafa : 0x0e171e
        let defaultCard:UInt32=light ? 0xf0f3f7 : 0x16242e
        let defaultAccent:UInt32=light ? 0x246ca8 : 0xad5260
        let bg=try pick(["bg-main","bg"],defaultBG)
        let card=try pick(["bg-card","skin-panel"],defaultCard)
        let accent=try pick(["skin-accent","primary","gold"],defaultAccent)
        let foreground:UInt32=light ? 0x000000 : 0xffffff
        let safeBG=Self.contrast(bg,foreground)>=4.5 ? bg : defaultBG
        let safeCard=Self.contrast(card,foreground)>=4.5 ? card : defaultCard
        let safeAccent=Self.contrast(accent,safeCard)>=3 ? accent : (light ? 0x246ca8 : 0xe6bc53)
        self.version=raw.version;self.name=name;self.mode=mode;self.mascot=raw.mascot;self.brandLogo=logo
        self.background=safeBG;self.card=safeCard;self.accent=safeAccent
        self.adjusted=safeBG != bg || safeCard != card || safeAccent != accent
        self.desktopLayout=raw.version==2 || raw.layout != nil || raw.stylesheet != nil
    }
    public static func contrast(_ a:UInt32,_ b:UInt32)->Double {
        func lum(_ value:UInt32)->Double {
            let rgb=[16,8,0].map{shift -> Double in
                let x=Double((value>>shift)&255)/255
                return x<=0.04045 ? x/12.92 : pow((x+0.055)/1.055,2.4)
            }
            return rgb[0]*0.2126+rgb[1]*0.7152+rgb[2]*0.0722
        }
        let x=lum(a),y=lum(b)
        return (max(x,y)+0.05)/(min(x,y)+0.05)
    }
}
public struct SkinPackage:Sendable {
    public let definition:SkinDefinition
    public let mascotPNG:Data?
    public init(definition:SkinDefinition,mascotPNG:Data?=nil) {
        self.definition=definition;self.mascotPNG=mascotPNG
    }
}
