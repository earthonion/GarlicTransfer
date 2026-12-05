import SwiftUI
import GarlicCore

struct SupporterMembershipCard:View {
    @AppStorage("privacyMode") private var privacyMode=false
    let membership:SupporterMembership
    let accent:Color
    let dashboard:URL
    let preview:Bool
    var username:String?=nil
    private var now:Date {Date()}
    private var isActive:Bool {membership.active(at:now)}
    private var isExpired:Bool {membership.expired(at:now)}
    private var planLabel:String {
        switch membership.plan {case .monthly:return "Monthly supporter";case .oneTime:return "One-time supporter";case .unknown:return "Supporter"}
    }
    private var dateLabel:String {
        if isExpired{return "Expired"}
        return "Current access ends"
    }
    var body:some View {
        VStack(spacing:14) {
            Image(systemName:"heart.fill").font(.system(size:34,weight:.semibold)).foregroundStyle(accent).accessibilityHidden(true)
            Text("Thank you for supporting GarlicSaves!").font(.title2.bold()).multilineTextAlignment(.center)
            if preview {
                Label("Supporter preview · sample data",systemImage:"eye").font(.caption.weight(.medium)).foregroundStyle(.secondary)
            }
            if let username,!preview,!privacyMode {Text(username).font(.subheadline.weight(.medium)).foregroundStyle(.secondary)}
            HStack(spacing:6){
                Image(systemName:isExpired ? "clock.badge.exclamationmark" : (isActive ? "checkmark.seal.fill" : "questionmark.circle"))
                Text(LocalizedStringKey(isExpired ? "Priority expired" : (isActive ? "Priority active" : "Status unavailable")))
            }.font(.subheadline.weight(.semibold)).foregroundStyle(isExpired ? Color.orange : accent)
            Text(LocalizedStringKey(planLabel)).font(.subheadline).foregroundStyle(.secondary)
            if let days=membership.daysRemaining(at:now) {
                Group { if days==0 {Text("0 days")} else if days==1 {Text("\(days) day")} else {Text("\(days) days")} }
                    .font(.system(size:34,weight:.bold,design:.rounded)).monospacedDigit()
                Text(LocalizedStringKey(isExpired ? "Access has ended" : "Remaining in current period")).font(.caption).foregroundStyle(.secondary)
                if let fraction=membership.remainingFraction(at:now) {
                    ProgressView(value:fraction).tint(accent).accessibilityLabel("Current membership time remaining")
                }
            }
            Divider()
            if let date=membership.expiresAt {
                LabeledContent(LocalizedStringKey(dateLabel)){Text(date,format:.dateTime.month(.abbreviated).day().year()).font(.subheadline.monospacedDigit())}
            }
            if !isExpired,membership.automaticRenewal==true,let renewal=membership.nextRenewal {
                LabeledContent("Scheduled renewal"){Text(renewal,format:.dateTime.month(.abbreviated).day().year()).font(.subheadline.monospacedDigit())}
            }
            if membership.plan == .monthly || (membership.plan == .unknown && membership.automaticRenewal != nil) {
                LabeledContent("Automatic renewal") {
                    Label(LocalizedStringKey(membership.renewalLabel),systemImage:membership.automaticRenewal==true ? "checkmark.circle.fill" : (membership.automaticRenewal==false ? "xmark.circle" : "questionmark.circle"))
                        .foregroundStyle(membership.automaticRenewal==true ? Color.green : .secondary)
                }.font(.subheadline)
            }
            Text(LocalizedStringKey(renewalNote)).font(.caption).foregroundStyle(.secondary).frame(maxWidth:.infinity,alignment:.leading)
            Divider()
            VStack(alignment:.leading,spacing:10) {
                Text(LocalizedStringKey(isExpired ? "Supporter benefits" : "Your priority benefits")).font(.subheadline.weight(.semibold))
                benefit("Priority queue",symbol:"bolt.fill")
                benefit("Faster decryption & encryption",symbol:"timer")
                benefit("No API job rate limits",symbol:"infinity")
            }.frame(maxWidth:.infinity,alignment:.leading)
            if membership.plan == .oneTime || membership.automaticRenewal==false || isExpired {
                Link(destination:URL(string:"https://garlicsaves.com/donate/priority")!) {
                    Text("Renew support").font(.subheadline.weight(.semibold)).frame(maxWidth:.infinity).frame(minHeight:32)
                }.buttonStyle(.borderedProminent).controlSize(.small).buttonBorderShape(.roundedRectangle(radius:10))
            }
            Link(destination:dashboard) {
                Label("GarlicSaves dashboard",systemImage:"arrow.up.right").font(.subheadline.weight(.medium)).frame(maxWidth:.infinity)
            }.buttonStyle(.bordered).buttonBorderShape(.roundedRectangle(radius:10))
        }.frame(maxWidth:.infinity).padding(.vertical,9)
    }
    private var renewalNote:String {
        if isExpired{return "Renew your support on GarlicSaves if you wish to continue priority access."}
        if membership.plan == .oneTime{return "This plan does not renew automatically. Renew manually to continue priority access."}
        switch membership.automaticRenewal {
        case true?:return "Your monthly plan is set to renew automatically. Payment and subscription management are handled outside the app."
        case false?:return "Automatic renewal is off. Access continues until the end of the current paid period."
        case nil:return "Automatic renewal has not been verified. Check your billing provider for the current status."
        }
    }
    private func benefit(_ label:String,symbol:String)->some View {
        HStack(spacing:10){
            Image(systemName:symbol).foregroundStyle(isExpired ? Color.secondary : accent).frame(width:24)
            Text(LocalizedStringKey(label)).font(.subheadline)
        }.accessibilityElement(children:.combine)
    }
}
