import Foundation
import Darwin
import GarlicCore

struct LocatedConsole: Identifiable, Sendable {
    let ip: String
    let info: ConsoleInfo
    var id: String { ip }
}

enum LANDiscovery {
    private static let query = Data("SRCH * HTTP/1.1\ndevice-discovery-protocol-version:00030000\n".utf8)

    static func wifi() throws -> (local: UInt32, mask: UInt32) {
        var head: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&head) == 0, let first = head else {
            throw WorkerError.invalid("Could not read Wi-Fi network details.")
        }
        defer { freeifaddrs(first) }
        var next: UnsafeMutablePointer<ifaddrs>? = first
        while let ptr = next {
            let value = ptr.pointee
            next = value.ifa_next
            guard String(cString: value.ifa_name) == "en0",
                  (value.ifa_flags & UInt32(IFF_UP)) != 0,
                  let address = value.ifa_addr, address.pointee.sa_family == sa_family_t(AF_INET),
                  let netmask = value.ifa_netmask else { continue }
            let local = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            let mask = netmask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            if IPv4DiscoveryScope.isPrivate(local) { return (local, mask) }
        }
        throw WorkerError.invalid("Join the same private IPv4 Wi-Fi network as your PS5 first.")
    }

    private static func address(_ host: UInt32, port: UInt16) -> sockaddr_in {
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr = in_addr(s_addr: host.bigEndian)
        return address
    }

    static func scan(manualIP: String?, cachedIP: String?, responseWindow: TimeInterval = 3) throws -> [LocatedConsole] {
        let (local, mask) = try wifi()
        let targets: [UInt32]
        if let manualIP {
            guard let target = IPv4DiscoveryScope.parse(manualIP), IPv4DiscoveryScope.allowed(target, local: local, mask: mask) else {
                throw WorkerError.invalid("Enter a PS5 IPv4 address on the same Wi-Fi subnet.")
            }
            targets = [target]
        } else {
            targets = IPv4DiscoveryScope.expandedTargets(local: local, mask: mask, preferred: cachedIP.flatMap(IPv4DiscoveryScope.parse))
        }
        guard !targets.isEmpty else { throw WorkerError.invalid("No usable local Wi-Fi addresses. Try entering the PS5 IP manually.") }
        let fd = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard fd >= 0 else { throw WorkerError.invalid("Could not open UDP discovery socket.") }
        defer { Darwin.close(fd) }
        var source = address(local, port: 0)
        let bound = withUnsafePointer(to: &source) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bound == 0, fcntl(fd, F_SETFL, O_NONBLOCK) != -1 else {
            throw WorkerError.invalid("Could not bind Wi-Fi discovery socket. Check Local Network permission.")
        }
        let expected = Set(targets)
        var sent = 0
        var replies: [UInt32: LocatedConsole] = [:]
        var buffer = [UInt8](repeating: 0, count: 4096)
        func readReplies() {
            // Bound each drain, so unrelated datagrams cannot keep the scan alive.
            for _ in 0..<32 {
                var peer = sockaddr_in()
                var size = socklen_t(MemoryLayout<sockaddr_in>.size)
                let count = buffer.withUnsafeMutableBytes { bytes in
                    withUnsafeMutablePointer(to: &peer) { pointer in
                        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                            Darwin.recvfrom(fd, bytes.baseAddress, bytes.count, 0, $0, &size)
                        }
                    }
                }
                guard count > 0 else { break }
                let sender = UInt32(bigEndian: peer.sin_addr.s_addr)
                guard expected.contains(sender),
                      let info = ConsoleInfo.parse(String(decoding: buffer.prefix(count), as: UTF8.self)) else { continue }
                replies[sender] = LocatedConsole(ip: IPv4DiscoveryScope.text(sender), info: info)
            }
        }
        // UDP unicast only. Never send broadcast or multicast, and never probe outside Wi-Fi.
        for target in targets {
            var destination = address(target, port: 1006)
            let count = query.withUnsafeBytes { bytes in
                withUnsafePointer(to: &destination) { pointer in
                    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        Darwin.sendto(fd, bytes.baseAddress, bytes.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                    }
                }
            }
            if count == query.count { sent += 1 }
            readReplies()
            if targets.count > 1 { Thread.sleep(forTimeInterval: 0.004) }
        }
        let deadline = ProcessInfo.processInfo.systemUptime + max(0.2,min(responseWindow,3))
        var retryAt=ProcessInfo.processInfo.systemUptime+0.6
        while ProcessInfo.processInfo.systemUptime < deadline {
            if targets.count==1,replies.isEmpty,ProcessInfo.processInfo.systemUptime>=retryAt {
                var destination=address(targets[0],port:1006)
                let count=query.withUnsafeBytes{bytes in
                    withUnsafePointer(to:&destination){p in p.withMemoryRebound(to:sockaddr.self,capacity:1){
                        Darwin.sendto(fd,bytes.baseAddress,bytes.count,0,$0,socklen_t(MemoryLayout<sockaddr_in>.size))
                    }}
                }
                if count==query.count {sent+=1}
                retryAt=ProcessInfo.processInfo.systemUptime+0.6
            }
            var poller = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            if Darwin.poll(&poller, 1, 100) > 0 { readReplies() }
            if targets.count == 1 && !replies.isEmpty { break }
        }
        if sent == 0 { throw WorkerError.invalid("Wi-Fi requests could not be sent. Allow Local Network access in iOS Settings, then retry.") }
        return replies.keys.sorted().compactMap { replies[$0] }
    }
}
