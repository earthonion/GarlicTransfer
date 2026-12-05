import SwiftUI
import Darwin
import UIKit

private struct PortProbe: Identifiable, Sendable {
    let port: UInt16
    let udp: Bool
    let ipv6: Bool
    var id: String { "\(udp ? "UDP" : "TCP") \(port) · IPv\(ipv6 ? 6 : 4)" }
    static let checks: [PortProbe] = [
        .init(port:1004,udp:false,ipv6:false),
        .init(port:1005,udp:false,ipv6:false),
        .init(port:1006,udp:true,ipv6:false),
        .init(port:1005,udp:false,ipv6:true),
        .init(port:1004,udp:false,ipv6:true),
        .init(port:1006,udp:true,ipv6:true),
        .init(port:11004,udp:false,ipv6:false),
        .init(port:11005,udp:false,ipv6:false),
        .init(port:11006,udp:true,ipv6:false)
    ]
    func run() -> PortResult {
        let fd = Darwin.socket(ipv6 ? AF_INET6 : AF_INET, udp ? SOCK_DGRAM : SOCK_STREAM, udp ? IPPROTO_UDP : IPPROTO_TCP)
        guard fd >= 0 else { return failure("socket",errno) }
        defer { Darwin.close(fd) }
        // IPv6-only avoids conflating dual-stack and separate IPv4 binding.
        if ipv6 {
            var only: Int32 = 1
            let result = setsockopt(fd,IPPROTO_IPV6,IPV6_V6ONLY,&only,socklen_t(MemoryLayout<Int32>.size))
            guard result == 0 else { return failure("IPV6_V6ONLY",errno) }
        }
        let result: Int32
        if ipv6 {
            var addr = sockaddr_in6()
            addr.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size)
            addr.sin6_family = sa_family_t(AF_INET6)
            addr.sin6_port = port.bigEndian
            result = withUnsafePointer(to:&addr) { pointer in
                pointer.withMemoryRebound(to:sockaddr.self,capacity:1) {
                    Darwin.bind(fd,$0,socklen_t(MemoryLayout<sockaddr_in6>.size))
                }
            }
        } else {
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = port.bigEndian
            result = withUnsafePointer(to:&addr) { pointer in
                pointer.withMemoryRebound(to:sockaddr.self,capacity:1) {
                    Darwin.bind(fd,$0,socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
        }
        guard result == 0 else { return failure("bind",errno) }
        if !udp {
            guard Darwin.listen(fd,1) == 0 else { return failure("listen",errno) }
        }
        return PortResult(probe:self,passed:true,detail:udp ? "Bind succeeded" : "Bind and listen succeeded")
    }
    private func failure(_ stage:String,_ code:Int32) -> PortResult {
        PortResult(probe:self,passed:false,detail:"\(stage): \(String(cString:strerror(code))) (errno \(code))")
    }
}
private struct PortResult: Identifiable, Sendable {
    let probe: PortProbe
    let passed: Bool
    let detail: String
    var id:String { probe.id }
}

@MainActor struct NetworkDiagnosticsView: View {
    @AppStorage("privacyMode") private var privacyMode=false
    @State private var running = false
    @State private var results: [PortResult] = []
    @State private var copied = false
    @Environment(\.openURL) private var openURL
    private var report: String {
        (["GarlicTransfer iOS network diagnostics",
          "iOS \(UIDevice.current.systemVersion)",
          "TCP checks bind + listen, UDP checks bind only.",
          "IPv6 sockets are IPv6-only. No traffic sent.",
          "Local Network permission and PS5 reachability are separate from binding."] +
          results.map { "\($0.id): \($0.passed ? "PASS" : "FAIL") — \($0.detail)" }).joined(separator:"\n")
    }
    var body: some View {
        List {
            Section("Compatibility test") {
                Text("Checks whether this signed app can open the ports used by the PS5 transfer protocol. Each socket closes immediately after its test. No pairing, network messages, or save transfers are performed.").font(.subheadline)
                Button {
                    running = true; results = []; copied = false
                    Task {
                        let checks = await Task.detached(priority:.userInitiated) {
                            PortProbe.checks.map { $0.run() }
                        }.value
                        results = checks
                        running = false
                    }
                } label: {
                    HStack {
                        Label(running ? "Testing…" : "Run compatibility test",systemImage:"network")
                        if running { Spacer(); ProgressView() }
                    }
                }.disabled(running)
                if !results.isEmpty {
                    Button {
                        UIPasteboard.general.string = privacyMode ? "Diagnostic results hidden in Privacy Mode." : report
                        copied = true
                    } label: { Label(copied ? "Copied" : "Copy diagnostic results",systemImage:"doc.on.doc") }
                    ShareLink(item:privacyMode ? "Diagnostic results hidden in Privacy Mode." : report) { Label("Share diagnostic results",systemImage:"square.and.arrow.up") }
                }
            }
            Section("Required PS5 ports") {
                ForEach(PortProbe.checks.filter { $0.port < 1024 }) { probe in
                    resultRow(probe)
                }
            }
            Section("Alternative ports") {
                ForEach(PortProbe.checks.filter { $0.port >= 1024 }) { probe in
                    resultRow(probe)
                }
                Text("Passing alternative ports does not establish that the PS5 accepts them.").font(.caption).foregroundStyle(.secondary)
            }
            Section("Local network access") {
                Button("Open iOS app settings") {
                    if let url = URL(string:UIApplication.openSettingsURLString) { openURL(url) }
                }
                Text("Allow Local Network access and confirm that Locate PS5 works. A successful bind does not prove inbound traffic is permitted or that pairing works.").font(.caption).foregroundStyle(.secondary)
            }
        }.navigationTitle("Network Diagnostics").navigationBarTitleDisplayMode(.inline)
    }
    private func resultRow(_ probe:PortProbe) -> some View {
        let result = results.first { $0.id == probe.id }
        return HStack(alignment:.top) {
            VStack(alignment:.leading,spacing:4) {
                Text(probe.id)
                if let result { Text((privacyMode ? "Hidden in Privacy mode" : result.detail)).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer()
            if let result {
                Label(result.passed ? "Pass" : "Fail",systemImage:result.passed ? "checkmark.circle.fill" : "xmark.circle.fill").font(.caption).foregroundStyle(result.passed ? Color.green : Color.orange)
            } else {
                Text(running ? "Testing" : "Not tested").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}
