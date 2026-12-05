import SwiftUI
import GarlicCore

// Display-only account aliases. Never modify the real account values.
@MainActor extension Model {
    func privacyAccountName(_ account:SavedPSNAccount,enabled:Bool)->String {
        guard enabled else{return account.name}
        return localized("Account \((psnAccounts.accounts.firstIndex(where:{$0.id==account.id}) ?? 0)+1)")
    }
}

// SwiftUI secure entry prevents the original value from becoming a display label.
struct PrivacyTextField:View {
    @AppStorage("privacyMode") private var privacyMode=false
    let title:LocalizedStringKey
    @Binding var text:String
    init(_ title:LocalizedStringKey,text:Binding<String>) {
        self.title=title
        self._text=text
    }
    var body:some View {
        Group {
            if privacyMode {
                SecureField(title,text:$text).textContentType(nil)
            } else {
                TextField(title,text:$text)
            }
        }
    }
}

extension View {
    // Search queries are intentionally visible in both modes. Keep the native
    // navigation search layout instead of inserting a field into the top safe area.
    func privacySearchable(text:Binding<String>,prompt:LocalizedStringKey)->some View {
        searchable(text:text,prompt:Text(prompt))
    }
}
