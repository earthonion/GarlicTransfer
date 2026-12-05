import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// A dedicated copy-mode picker. The delegate owns its callbacks and
/// delivers the selected file before the SwiftUI presentation is cleared.
struct SkinDocumentPicker:UIViewControllerRepresentable {
    let onPick:(URL)->Void
    let onCancel:()->Void
    func makeCoordinator()->Coordinator {Coordinator(onPick:onPick,onCancel:onCancel)}
    func makeUIViewController(context:Context)->UIDocumentPickerViewController {
        let picker=UIDocumentPickerViewController(forOpeningContentTypes:[.zip,.json,.data],asCopy:true)
        picker.allowsMultipleSelection=false
        picker.delegate=context.coordinator
        return picker
    }
    func updateUIViewController(_ controller:UIDocumentPickerViewController,context:Context){}
    final class Coordinator:NSObject,UIDocumentPickerDelegate {
        let onPick:(URL)->Void
        let onCancel:()->Void
        private var finished=false
        init(onPick:@escaping(URL)->Void,onCancel:@escaping()->Void) {
            self.onPick=onPick;self.onCancel=onCancel
        }
        func documentPicker(_ controller:UIDocumentPickerViewController,didPickDocumentsAt urls:[URL]) {
            guard !finished else{return}
            finished=true
            if let url=urls.first {onPick(url)} else {onCancel()}
        }
        func documentPickerWasCancelled(_ controller:UIDocumentPickerViewController) {
            guard !finished else{return}
            finished=true;onCancel()
        }
    }
}
