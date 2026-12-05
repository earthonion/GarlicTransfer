import SwiftUI
import UIKit
import ImageIO
import GarlicCore

struct LocalSkin:Codable,Identifiable,Sendable {
    let id:UUID
    let definition:SkinDefinition
    let mascot:Data?
    var scheme:ColorScheme {definition.mode=="light" ? .light : .dark}
    static func color(_ value:UInt32)->Color {
        Color(red:Double((value>>16)&255)/255,green:Double((value>>8)&255)/255,blue:Double(value&255)/255)
    }
    var accent:Color {Self.color(definition.accent)}
    var background:Color {Self.color(definition.background)}
    var card:Color {Self.color(definition.card)}
}
struct LocalSkins:Codable,Sendable {
    var skins:[LocalSkin]=[]
    var selectedID:UUID?
    var selected:LocalSkin? {skins.first{$0.id==selectedID}}
    static let capacity=24
    private static var file:URL {
        FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]
            .appendingPathComponent("GarlicTransferSkins",isDirectory:true).appendingPathComponent("skins.json")
    }
    static func load()->Self {
        let url=file
        guard let size=try? url.resourceValues(forKeys:[.fileSizeKey]).fileSize,size<=16*1024*1024,
              let data=try? Data(contentsOf:url),let value=try? JSONDecoder().decode(Self.self,from:data),
              value.skins.count<=capacity else{return Self()}
        return value
    }
    func persist()throws {
        let url=Self.file
        try FileManager.default.createDirectory(at:url.deletingLastPathComponent(),withIntermediateDirectories:true)
        let data=try JSONEncoder().encode(self)
        guard data.count<=16*1024*1024 else{throw WorkerError.invalid("Skin storage limit reached. Remove unused skins first.")}
        try data.write(to:url,options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
    }
    static func inbox()throws->URL {
        let root=FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0].appendingPathComponent("Skins",isDirectory:true)
        try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true)
        let values=try root.resourceValues(forKeys:[.isDirectoryKey,.isSymbolicLinkKey])
        guard values.isDirectory==true,values.isSymbolicLink != true else{throw WorkerError.invalid("Skins folder is not a regular directory.")}
        return root
    }
    static func inboxFiles()throws->[URL] {
        let root=try inbox()
        let files=try FileManager.default.contentsOfDirectory(at:root,includingPropertiesForKeys:[.isRegularFileKey,.isSymbolicLinkKey],options:[.skipsHiddenFiles])
        let candidates=try files.filter {url in
            guard ["zip","json"].contains(url.pathExtension.lowercased()) else{return false}
            let v=try url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
            return v.isRegularFile==true && v.isSymbolicLink != true
        }.sorted{$0.lastPathComponent<$1.lastPathComponent}
        guard candidates.count<=24 else{throw WorkerError.invalid("Put at most 24 skin files in the Skins folder at a time.")}
        return candidates
    }
    static func stage(_ url:URL)throws->URL {
        let access=url.startAccessingSecurityScopedResource()
        defer{if access {url.stopAccessingSecurityScopedResource()}}
        let v=try url.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey])
        guard v.isRegularFile==true,v.isSymbolicLink != true,let size=v.fileSize,size>0,size<=32*1024*1024 else{throw WorkerError.invalid("Choose a skin ZIP or JSON up to 32 MiB.")}
        let bytes=try Data(contentsOf:url)
        guard bytes.count<=32*1024*1024 else{throw WorkerError.invalid("Skin file exceeds 32 MiB.")}
        let ext=url.pathExtension.lowercased()
        let target=FileManager.default.temporaryDirectory.appendingPathComponent("skin-"+UUID().uuidString).appendingPathExtension(ext=="zip" ? "zip" : ext=="json" ? "json" : "data")
        try bytes.write(to:target,options:.atomic)
        return target
    }
    static func read(_ url:URL)throws->[LocalSkin] {
        let access=url.startAccessingSecurityScopedResource()
        defer{if access {url.stopAccessingSecurityScopedResource()}}
        // Coordinate provider-backed documents and identify ZIPs by content.
        // Some Files providers report ZIPs with a generic data UTI.
        var coordinationError:NSError?
        var readResult:Result<Data,Error>?
        NSFileCoordinator().coordinate(readingItemAt:url,options:[],error:&coordinationError){readURL in
            readResult=Result {
                let values=try readURL.resourceValues(forKeys:[.fileSizeKey,.isRegularFileKey,.isSymbolicLinkKey])
                guard values.isRegularFile==true,values.isSymbolicLink != true,let size=values.fileSize,size>0,size<=32*1024*1024 else{throw WorkerError.invalid("Choose a skin JSON or ZIP up to 32 MiB.")}
                let data=try Data(contentsOf:readURL)
                guard data.count<=32*1024*1024 else{throw WorkerError.invalid("Skin file exceeds 32 MiB.")}
                return data
            }
        }
        if let coordinationError {throw coordinationError}
        guard let readResult else{throw WorkerError.invalid("Files did not provide the selected skin.")}
        let bytes=try readResult.get()
        let packages:[SkinPackage]
        if bytes.starts(with:[80,75,3,4]) || url.pathExtension.lowercased()=="zip" {
            packages=try SaveOwner.importSkinPackages(bytes)
        } else if url.pathExtension.lowercased()=="json" || bytes.count<=65536 {
            packages=[SkinPackage(definition:try SkinDefinition(json:bytes))]
        } else {throw WorkerError.invalid("Choose a .zip or .json skin file.")}
        return packages.map{package in
            LocalSkin(id:UUID(),definition:package.definition,mascot:thumbnail(package.mascotPNG))
        }
    }
    private static func thumbnail(_ data:Data?)->Data? {
        guard let data,let source=CGImageSourceCreateWithData(data as CFData,nil),
              let properties=CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
              let width=properties[kCGImagePropertyPixelWidth] as? Int,
              let height=properties[kCGImagePropertyPixelHeight] as? Int,
              width>0,height>0,width<=4096,height<=4096 else{return nil}
        let options=[kCGImageSourceCreateThumbnailFromImageAlways:true,kCGImageSourceThumbnailMaxPixelSize:256,kCGImageSourceCreateThumbnailWithTransform:true] as CFDictionary
        guard let image=CGImageSourceCreateThumbnailAtIndex(source,0,options) else{return nil}
        return UIImage(cgImage:image).pngData()
    }
}
