import SwiftUI
import GarlicCore

@MainActor func limitedAccountIDBinding(_ source:Binding<String>)->Binding<String> {
    Binding(get:{source.wrappedValue},set:{source.wrappedValue=AccountID.limitedInput($0)})
}
