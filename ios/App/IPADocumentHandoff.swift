import SwiftUI
import UIKit

/// Present the native document menu without preferring a particular signer.
@MainActor struct IPADocumentHandoff:UIViewRepresentable {
    let file:URL?
    let request:Int
    let onUnavailable:()->Void
    func makeCoordinator()->Coordinator {Coordinator(request:request)}
    func makeUIView(context:Context)->UIView {
        let view=UIView(frame:.zero)
        view.backgroundColor = .clear
        view.isUserInteractionEnabled=false
        return view
    }
    func updateUIView(_ view:UIView,context:Context) {
        guard let file,context.coordinator.lastRequest != request else{return}
        context.coordinator.lastRequest=request
        let coordinator=context.coordinator
        let onUnavailable=self.onUnavailable
        // Present after SwiftUI finishes its view update.
        DispatchQueue.main.async {
            guard view.window != nil else{onUnavailable();return}
            coordinator.present(file: file,anchor:view,onUnavailable:onUnavailable)
        }
    }
    static func dismantleUIView(_ uiView:UIView,coordinator:Coordinator) {
        coordinator.controller?.dismissMenu(animated:false)
        coordinator.controller=nil
    }
    @MainActor final class Coordinator:NSObject,UIDocumentInteractionControllerDelegate {
        var lastRequest:Int
        var controller:UIDocumentInteractionController?
        init(request:Int){lastRequest=request}
        func present(file:URL,anchor:UIView,onUnavailable:()->Void) {
            guard file.isFileURL,file.pathExtension.lowercased()=="ipa",
                  let values=try? file.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey]),
                  values.isRegularFile==true,values.isSymbolicLink != true,
                  FileManager.default.isReadableFile(atPath:file.path) else{onUnavailable();return}
            controller?.dismissMenu(animated:false)
            let next=UIDocumentInteractionController(url:file)
            // Let iOS infer the registered document type from the IPA.
            next.name=file.lastPathComponent
            next.delegate=self
            controller=next
            // Retain the controller while the menu and document transfer run.
            if !next.presentOpenInMenu(from:anchor.bounds,in:anchor,animated:true) {
                // Some signing apps declare the standard IPA type instead.
                next.uti="com.apple.itunes.ipa"
                if !next.presentOptionsMenu(from:anchor.bounds,in:anchor,animated:true) {
                    controller=nil
                    onUnavailable()
                }
            }
        }
    }
}
