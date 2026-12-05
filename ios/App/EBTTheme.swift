import SwiftUI
import UIKit

// Native interpretation of the EBT v2 desktop skin. No HTML or JavaScript
// runs on iOS; all existing SwiftUI actions and accessibility remain intact.
struct EBTColors {
    let scheme:ColorScheme
    private var light:Bool {scheme == .light}
    static func rgb(_ value:UInt32)->Color {
        Color(red:Double((value>>16)&255)/255,green:Double((value>>8)&255)/255,blue:Double(value&255)/255)
    }
    private func tone(_ dark:UInt32,_ lightValue:UInt32)->Color {
        Self.rgb(light ? lightValue : dark)
    }
    var gold:Color {tone(0xd8aa39,0x80540e)}
    var accent:Color {tone(0xe6bc53,0x80540e)}
    var border:Color {tone(0x604b1b,0xbca16b)}
    var text:Color {tone(0xfff8e9,0x30230d)}
    var muted:Color {tone(0xc4b282,0x705c36)}
    var base:Color {tone(0x0b0904,0xfff9eb)}
    var success:Color {tone(0xb5cb74,0x476b26)}
    var backdropTop:Color {tone(0x181205,0xf0e2bb)}
    var panelTop:Color {tone(0x1d1608,0xfffcf3)}
    var panelBottom:Color {tone(0x100d05,0xf7edcf)}
    var quickTop:Color {tone(0x352a12,0xf6e5b4)}
    var quickBottom:Color {tone(0x120e04,0xfff9eb)}
    var iconSurface:Color {tone(0x241b09,0xf1e0b3)}
    var radarSurface:Color {tone(0x1a1508,0xf7eac7)}
}
struct EBTBackdrop:View {
    @Environment(\.colorScheme) private var scheme
    private var colors:EBTColors {EBTColors(scheme:scheme)}
    var body:some View {
        RadialGradient(colors:[colors.backdropTop,colors.base],center:.topLeading,startRadius:0,endRadius:480)
    }
}
struct EBTCardStyle:ViewModifier {
    @Environment(\.colorScheme) private var scheme
    private var colors:EBTColors {EBTColors(scheme:scheme)}
    let enabled:Bool
    let fallback:Color
    var quickAction=false
    func body(content:Content)->some View {
        content.background {
            if enabled {
                RoundedRectangle(cornerRadius:18)
                    .fill(LinearGradient(colors:quickAction ? [colors.quickTop,colors.quickBottom] : [colors.panelTop,colors.panelBottom],startPoint:.topLeading,endPoint:.bottomTrailing))
                    .overlay {RoundedRectangle(cornerRadius:18).strokeBorder(quickAction ? colors.gold.opacity(0.75) : colors.border,lineWidth:1)}
                    .shadow(color:colors.gold.opacity(quickAction ? 0.10 : 0.04),radius:10)
            } else {
                RoundedRectangle(cornerRadius:18).fill(fallback)
            }
        }
    }
}
struct EBTListStyle:ViewModifier {
    let enabled:Bool
    var skinBackground:Color?=nil
    @ViewBuilder func body(content:Content)->some View {
        if enabled {
            content.scrollContentBackground(.hidden).background(EBTBackdrop().ignoresSafeArea())
        } else if let skinBackground {
            content.scrollContentBackground(.hidden).background(skinBackground.ignoresSafeArea())
        } else {content}
    }
}
struct EBTBrand:View {
    var logo:Data? = nil
    @Environment(\.colorScheme) private var scheme
    private var colors:EBTColors {EBTColors(scheme:scheme)}
    var body:some View {
        HStack(spacing:14) {
            Group {
                if let logo,let image=UIImage(data:logo) {
                    Image(uiImage:image).resizable().scaledToFit()
                } else {
                    Image(systemName:"gamecontroller.fill").resizable().scaledToFit().foregroundStyle(colors.accent)
                }
            }.frame(width:76,height:76)
                .accessibilityHidden(true)
                .shadow(color:colors.gold.opacity(0.20),radius:9)
            VStack(alignment:.leading,spacing:2) {
                Text("EBT").font(.custom("Rajdhani-Bold",size:38,relativeTo:.largeTitle)).foregroundStyle(colors.text)
                Text("PS5 SAVE MANAGEMENT").font(.custom("Rajdhani-SemiBold",size:12,relativeTo:.caption)).tracking(2).foregroundStyle(colors.gold)
                Text("GarlicTransfer · iOS").font(.custom("Rajdhani-Regular",size:14,relativeTo:.caption)).foregroundStyle(colors.muted)
            }
            Spacer(minLength:0)
        }.padding(.vertical,5)
        .accessibilityElement(children:.combine)
    }
}
struct EBTSectionTitle:View {
    @Environment(\.colorScheme) private var scheme
    private var colors:EBTColors {EBTColors(scheme:scheme)}
    let kicker:String
    let title:String
    let symbol:String
    var body:some View {
        HStack(spacing:10) {
            Image(systemName:symbol).font(.system(size:18,weight:.semibold))
                .foregroundStyle(colors.gold).frame(width:40,height:40)
                .background(colors.iconSurface,in:RoundedRectangle(cornerRadius:11))
                .overlay {RoundedRectangle(cornerRadius:11).strokeBorder(colors.border,lineWidth:1)}
                .accessibilityHidden(true)
            VStack(alignment:.leading,spacing:2) {
                Text(LocalizedStringKey(kicker)).font(.custom("Rajdhani-SemiBold",size:10,relativeTo:.caption2)).tracking(1.5).foregroundStyle(colors.gold)
                Text(LocalizedStringKey(title)).font(.custom("Rajdhani-Bold",size:22,relativeTo:.headline)).foregroundStyle(colors.text)
            }
        }.accessibilityElement(children:.combine)
    }
}
struct EBTRadar:View {
    @Environment(\.colorScheme) private var scheme
    private var colors:EBTColors {EBTColors(scheme:scheme)}
    let searching:Bool
    let connected:Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body:some View {
        VStack(spacing:8) {
            ZStack {
                Circle().fill(colors.radarSurface)
                AngularGradient(colors:[.clear,colors.gold.opacity(searching ? 0.3 : 0.13),.clear,.clear],center:.center,angle:.degrees(190)).clipShape(Circle())
                ForEach([0.35,0.67,0.90],id:\.self) {scale in
                    Circle().strokeBorder(colors.gold.opacity(0.27),lineWidth:1).scaleEffect(scale)
                }
                Rectangle().fill(colors.gold.opacity(0.25)).frame(width:1,height:104)
                Rectangle().fill(colors.gold.opacity(0.25)).frame(width:104,height:1)
                Image(systemName:"gamecontroller.fill").font(.system(size:29)).foregroundStyle(colors.accent)
                if connected {Circle().fill(colors.success).frame(width:8,height:8).offset(x:35,y:-40).shadow(color:colors.success,radius:5)}
                Circle().strokeBorder(colors.gold,lineWidth:1.5)
            }.frame(width:128,height:128)
                .shadow(color:colors.gold.opacity(0.20),radius:16)
                .accessibilityHidden(true)
            Text(LocalizedStringKey(searching ? "SCANNING LOCAL NETWORK" : connected ? "CONSOLE DISCOVERED" : "LOCAL NETWORK"))
                .font(.custom("Rajdhani-SemiBold",size:12,relativeTo:.caption)).tracking(1.4).foregroundStyle(colors.muted)
        }.frame(maxWidth:.infinity).padding(.vertical,8)
    }
}
struct EBTLibraryAction:View {
    @Environment(\.colorScheme) private var scheme
    private var colors:EBTColors {EBTColors(scheme:scheme)}
    var body:some View {
        HStack(spacing:12) {
            Image(systemName:"folder.fill").font(.title2).foregroundStyle(colors.gold)
            VStack(alignment:.leading) {
                Text("Browse local saves").font(.custom("Rajdhani-Bold",size:21,relativeTo:.headline)).foregroundStyle(colors.text)
                Text("Manage downloaded files").font(.custom("Rajdhani-Regular",size:15,relativeTo:.subheadline)).foregroundStyle(colors.muted)
            }
            Spacer()
            Image(systemName:"chevron.right").foregroundStyle(colors.gold)
        }.padding(14).modifier(EBTCardStyle(enabled:true,fallback:colors.base,quickAction:true))
    }
}
struct EBTGuide:View {
    @Environment(\.colorScheme) private var scheme
    private var colors:EBTColors {EBTColors(scheme:scheme)}
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            Text("GETTING STARTED").font(.custom("Rajdhani-SemiBold",size:11,relativeTo:.caption)).tracking(1.8).foregroundStyle(colors.gold)
            Text("Three steps to a transfer").font(.custom("Rajdhani-Bold",size:22,relativeTo:.headline)).foregroundStyle(colors.text)
            step("1","Find your PS5","Connect to the same local network.")
            step("2","Pair it once","Follow the pairing instructions on your console.")
            step("3","Download or upload","Keep a backup before transferring saves.")
            Divider().overlay(colors.border)
            Text("EBT · PS5 SAVE MANAGEMENT").font(.custom("Rajdhani-SemiBold",size:10,relativeTo:.caption2)).tracking(1).foregroundStyle(colors.muted)
            Text("Based on GarlicTransfer · GPL-3.0").font(.caption2).foregroundStyle(colors.muted)
        }.padding(16).frame(maxWidth:.infinity,alignment:.leading).modifier(EBTCardStyle(enabled:true,fallback:colors.base))
    }
    private func step(_ number:String,_ title:String,_ detail:String)->some View {
        HStack(alignment:.top,spacing:10) {
            Text(number).font(.custom("Rajdhani-Bold",size:16,relativeTo:.body)).foregroundStyle(colors.gold)
                .frame(width:24,height:24).overlay{Circle().strokeBorder(colors.gold.opacity(0.7),lineWidth:1)}
            VStack(alignment:.leading,spacing:2) {
                Text(LocalizedStringKey(title)).font(.custom("Rajdhani-SemiBold",size:17,relativeTo:.body)).foregroundStyle(colors.text)
                Text(LocalizedStringKey(detail)).font(.custom("Rajdhani-Regular",size:15,relativeTo:.subheadline)).foregroundStyle(colors.muted)
            }
        }
    }
}
