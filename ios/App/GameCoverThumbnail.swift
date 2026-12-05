import SwiftUI
import UIKit
import ImageIO
import GarlicCore

private final class CoverNoRedirect:NSObject,URLSessionTaskDelegate,@unchecked Sendable {
    func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping @Sendable (URLRequest?)->Void) {
        completionHandler(nil)
    }
}
private actor GameCoverCache {
    static let shared=GameCoverCache()
    private let urls:[String:URL]={
        guard let file=Bundle.main.url(forResource:"PS5CoverURLs",withExtension:"json"),
              let bytes=try? Data(contentsOf:file) else{return [:]}
        return GameCoverIndex.decode(bytes)
    }()
    private let folder=FileManager.default.urls(for:.cachesDirectory,in:.userDomainMask)[0].appendingPathComponent("GameCoverThumbnails-v1",isDirectory:true)
    private var requests:[String:Task<Data?,Never>]=[:]
    private var retryAfter:[String:Date]=[:]
    private let session:URLSession={
        let config=URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest=10;config.timeoutIntervalForResource=20
        config.httpCookieStorage=nil;config.urlCredentialStorage=nil
        config.urlCache=nil;config.httpShouldSetCookies=false;config.httpMaximumConnectionsPerHost=3
        return URLSession(configuration:config,delegate:CoverNoRedirect(),delegateQueue:nil)
    }()
    func thumbnail(_ id:String) async ->Data? {
        guard let key=SaveGameGrouping.titleID(id),let url=urls[key] else{return nil}
        let file=folder.appendingPathComponent(key+".jpg")
        if let size=try? file.resourceValues(forKeys:[.fileSizeKey]).fileSize,
           size>0,size<=256*1024,let bytes=try? Data(contentsOf:file),
           CGImageSourceCreateWithData(bytes as CFData,nil) != nil {
            try? FileManager.default.setAttributes([.modificationDate:Date()],ofItemAtPath:file.path)
            return bytes
        }
        if let pending=requests[key]{return await pending.value}
        if let until=retryAfter[key],until>Date(){return nil}
        let client=session
        let pending=Task<Data?,Never>{
            do {
                var request=URLRequest(url:url);request.cachePolicy = .reloadIgnoringLocalCacheData
                request.setValue("image/*",forHTTPHeaderField:"Accept")
                let (stream,response)=try await client.bytes(for:request)
                guard let http=response as? HTTPURLResponse,http.statusCode==200,
                      http.mimeType?.hasPrefix("image/")==true,
                      response.expectedContentLength<=2*1024*1024 else{return nil}
                var bytes=Data()
                for try await byte in stream {
                    guard bytes.count<2*1024*1024 else{return nil}
                    bytes.append(byte)
                }
                guard let source=CGImageSourceCreateWithData(bytes as CFData,nil),
                      let properties=CGImageSourceCopyPropertiesAtIndex(source,0,nil) as? [CFString:Any],
                      let width=properties[kCGImagePropertyPixelWidth] as? Int,
                      let height=properties[kCGImagePropertyPixelHeight] as? Int,
                      width>0,height>0,width<=4096,height<=4096,
                      let image=CGImageSourceCreateThumbnailAtIndex(source,0,[
                        kCGImageSourceCreateThumbnailFromImageAlways:true,
                        kCGImageSourceThumbnailMaxPixelSize:192,
                        kCGImageSourceCreateThumbnailWithTransform:true
                      ] as CFDictionary) else{return nil}
                let out=NSMutableData()
                guard let writer=CGImageDestinationCreateWithData(out,"public.jpeg" as CFString,1,nil) else{return nil}
                CGImageDestinationAddImage(writer,image,[kCGImageDestinationLossyCompressionQuality:0.85] as CFDictionary)
                guard CGImageDestinationFinalize(writer),out.length<=256*1024 else{return nil}
                return out as Data
            }catch{return nil}
        }
        requests[key]=pending
        let bytes=await pending.value
        requests[key]=nil
        if let bytes {
            try? FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
            try? bytes.write(to:file,options:.atomic)
            prune()
        } else {
            retryAfter[key]=Date().addingTimeInterval(15*60)
        }
        return bytes
    }
    private func prune() {
        let fm=FileManager.default
        guard let files=try? fm.contentsOfDirectory(at:folder,includingPropertiesForKeys:[.contentModificationDateKey,.fileSizeKey],options:.skipsHiddenFiles) else{return}
        let entries=files.compactMap { file -> (URL,Date,Int)? in
            guard let values=try? file.resourceValues(forKeys:[.contentModificationDateKey,.fileSizeKey]),let size=values.fileSize else{return nil}
            return (file,values.contentModificationDate ?? .distantPast,size)
        }.sorted{$0.1<$1.1}
        var total=entries.reduce(0){$0+$1.2},count=entries.count
        for entry in entries where total>24*1024*1024 || count>400 {
            if (try? fm.removeItem(at:entry.0)) != nil {total-=entry.2;count-=1}
        }
    }
}
struct GameCoverThumbnail:View {
    let titleID:String
    let accent:Color
    let enabled:Bool
    @State private var bytes:Data?
    var body:some View {
        ZStack {
            RoundedRectangle(cornerRadius:10).fill(accent.opacity(0.12))
            if enabled,let bytes,let image=UIImage(data:bytes) {
                Image(uiImage:image).resizable().scaledToFill()
            } else {
                Image(systemName:"gamecontroller.fill").font(.system(size:20)).foregroundStyle(accent)
            }
        }.frame(width:46,height:46).clipShape(RoundedRectangle(cornerRadius:10))
            .accessibilityHidden(true)
            .task(id:titleID+String(enabled)) {
                bytes=nil
                guard enabled else{return}
                let result=await GameCoverCache.shared.thumbnail(titleID)
                guard !Task.isCancelled else{return}
                bytes=result
            }
    }
}
