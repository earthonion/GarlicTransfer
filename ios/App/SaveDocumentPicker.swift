import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Use the native document picker directly, with explicit file/folder mode.
struct SaveDocumentPicker:UIViewControllerRepresentable {
    let folders:Bool
    let onPick:([URL])->Void
    let onCancel:()->Void
    func makeCoordinator()->Coordinator {Coordinator(parent:self)}
    func makeUIViewController(context:Context)->UIDocumentPickerViewController {
        // Copy files into the importing app rather than relying on the
        // provider URL after dismissal. Folder workspaces stay open in place
        // so edits and security-scoped access retain their existing meaning.
        let picker=UIDocumentPickerViewController(forOpeningContentTypes:folders ? [.folder] : [.data,.zip],asCopy:!folders)
        // Avoid the multi-select Open confirmation path that can stall on iOS.
        // The local ZIP browser supports batch selection.
        picker.allowsMultipleSelection = false
        picker.delegate=context.coordinator
        return picker
    }
    func updateUIViewController(_ uiViewController:UIDocumentPickerViewController,context:Context) {
        context.coordinator.parent=self
    }
    final class Coordinator:NSObject,UIDocumentPickerDelegate {
        var parent:SaveDocumentPicker
        private var finished=false
        init(parent:SaveDocumentPicker){self.parent=parent}
        func documentPicker(_ controller:UIDocumentPickerViewController,didPickDocumentsAt urls:[URL]) {
            guard !finished else{return}
            finished=true
            if urls.isEmpty {parent.onCancel()} else{parent.onPick(urls)}
        }
        func documentPickerWasCancelled(_ controller:UIDocumentPickerViewController) {
            guard !finished else{return}
            finished=true;parent.onCancel()
        }
    }
}
