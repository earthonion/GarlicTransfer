import SwiftUI
import UIKit

struct IPAExportRequest:Identifiable {
    let id=UUID()
    let file:URL
}
/// Export a copy through the system Files picker. The user chooses the
/// destination, avoiding cross-app open-in-place access to our container.
struct IPAExportPicker:UIViewControllerRepresentable {
    let file:URL
    let onFinish:()->Void
    func makeCoordinator()->Coordinator {Coordinator(onFinish:onFinish)}
    func makeUIViewController(context:Context)->UIDocumentPickerViewController {
        let picker=UIDocumentPickerViewController(forExporting:[file],asCopy:true)
        picker.delegate=context.coordinator
        return picker
    }
    func updateUIViewController(_ controller:UIDocumentPickerViewController,context:Context){}
    final class Coordinator:NSObject,UIDocumentPickerDelegate {
        let onFinish:()->Void
        init(onFinish:@escaping()->Void){self.onFinish=onFinish}
        func documentPicker(_ controller:UIDocumentPickerViewController,didPickDocumentsAt urls:[URL]){onFinish()}
        func documentPickerWasCancelled(_ controller:UIDocumentPickerViewController){onFinish()}
    }
}
