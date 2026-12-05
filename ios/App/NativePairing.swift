import Foundation
import Darwin
import Security
import GarlicCore

// Native port of the desktop pairing-only listener (poc/dt_pair.py).
// Does not send an encrypted transfer response or write anything to the console.
enum NativePairing {
    struct SocketClosed:LocalizedError {
        let detail:String
        var errorDescription:String? {"PS5 closed the connection: "+detail}
    }
    static func error(_ stage:String,_ code:Int32 = errno) -> WorkerError {
        .invalid("\(stage): \(String(cString:strerror(code))) (errno \(code))")
    }
    static func address(_ ip:UInt32,port:UInt16)->sockaddr_in {
        var a=sockaddr_in()
        a.sin_len=UInt8(MemoryLayout<sockaddr_in>.size)
        a.sin_family=sa_family_t(AF_INET)
        a.sin_port=port.bigEndian
        a.sin_addr=in_addr(s_addr:ip.bigEndian)
        return a
    }
    static func socket(_ udp:Bool) throws -> Int32 {
        let fd=Darwin.socket(AF_INET,udp ? SOCK_DGRAM : SOCK_STREAM,udp ? IPPROTO_UDP : IPPROTO_TCP)
        guard fd>=0 else { throw error("socket") }
        return fd
    }
    static func bind(_ fd:Int32,ip:UInt32,port:UInt16) throws {
        var one:Int32=1
        guard setsockopt(fd,SOL_SOCKET,SO_REUSEADDR,&one,socklen_t(MemoryLayout<Int32>.size))==0 else { throw error("SO_REUSEADDR") }
        var a=address(ip,port:port)
        let rc=withUnsafePointer(to:&a){ p in p.withMemoryRebound(to:sockaddr.self,capacity:1){Darwin.bind(fd,$0,socklen_t(MemoryLayout<sockaddr_in>.size))} }
        guard rc==0 else { throw error("bind port \(port)") }
    }
    private static func localRoute(_ peer:UInt32) throws -> UInt32 {
        let fd=try socket(true);defer{Darwin.close(fd)}
        var target=address(peer,port:1006)
        let rc=withUnsafePointer(to:&target){ p in p.withMemoryRebound(to:sockaddr.self,capacity:1){Darwin.connect(fd,$0,socklen_t(MemoryLayout<sockaddr_in>.size))} }
        guard rc==0 else { throw error("local route") }
        var local=sockaddr_in(), len=socklen_t(MemoryLayout<sockaddr_in>.size)
        let result=withUnsafeMutablePointer(to:&local){ p in p.withMemoryRebound(to:sockaddr.self,capacity:1){Darwin.getsockname(fd,$0,&len)} }
        guard result==0 else { throw error("local address") }
        let ip=UInt32(bigEndian:local.sin_addr.s_addr)
        guard ip != 0,IPv4DiscoveryScope.isPrivate(ip) else { throw WorkerError.invalid("No private IPv4 route to the console.") }
        return ip
    }
    static func nonblocking(_ fd:Int32) throws {
        let flags=fcntl(fd,F_GETFL,0)
        guard flags>=0,fcntl(fd,F_SETFL,flags|O_NONBLOCK)==0 else { throw error("nonblocking") }
    }
    static func ready(_ fd:Int32,_ events:Int16,deadline:Date) throws {
        while Date()<deadline {
            try Task.checkCancellation()
            var p=pollfd(fd:fd,events:events,revents:0)
            let result=Darwin.poll(&p,1,200)
            if result>0 {
                if p.revents & events != 0 { return }
                if p.revents & Int16(POLLHUP) != 0 {throw SocketClosed(detail:"socket hang-up")}
                if p.revents & Int16(POLLERR|POLLNVAL) != 0 {throw error("Socket poll",EIO)}
            }
            if result<0 && errno != EINTR { throw error("poll") }
        }
        throw WorkerError.invalid("Pairing request timed out.")
    }
    static func read(_ fd:Int32,count:Int,deadline:Date) throws -> Data {
        guard count>=0,count<=0x400010 else { throw WorkerError.invalid("Invalid record size") }
        var bytes=[UInt8](repeating:0,count:count),offset=0
        while offset<count {
            try ready(fd,Int16(POLLIN),deadline:deadline)
            let n=bytes.withUnsafeMutableBytes{Darwin.recv(fd,$0.baseAddress!.advanced(by:offset),count-offset,0)}
            if n==0 {throw SocketClosed(detail:"received \(offset) of \(count) expected bytes")}
            if n<0 {
                let code=errno
                if code==EINTR || code==EAGAIN || code==EWOULDBLOCK {continue}
                if code==ECONNRESET || code==ENOTCONN {throw SocketClosed(detail:"receive errno \(code), \(offset)/\(count) bytes")}
                throw error("receive",code)
            }
            offset+=n
        }
        return Data(bytes)
    }
    static func send(_ fd:Int32,data:Data,deadline:Date) throws {
        var offset=0
        while offset<data.count {
            try ready(fd,Int16(POLLOUT),deadline:deadline)
            let n=data.withUnsafeBytes{Darwin.send(fd,$0.baseAddress!.advanced(by:offset),data.count-offset,0)}
            if n<0 {
                let code=errno
                if code==EINTR || code==EAGAIN || code==EWOULDBLOCK {continue}
                if code==ECONNRESET || code==EPIPE || code==ENOTCONN {throw SocketClosed(detail:"send errno \(code), \(offset)/\(data.count) bytes")}
                throw error("send",code)
            }
            guard n>0 else{throw SocketClosed(detail:"sent \(offset) of \(data.count) bytes")}
            offset+=n
        }
    }
    private static func receiveRecord(_ fd:Int32,keys:WorkerClient.DerivedKeys,sequence:UInt64,deadline:Date) throws -> Data {
        let header=try read(fd,count:24,deadline:deadline)
        let size=try PairingWire.recordSize(header,sequence:sequence)
        let bytes=try read(fd,count:size+16,deadline:deadline)
        return try PairingWire.openRecord(header:header,encrypted:bytes,key:keys.receiveKey,noncePrefix:keys.receiveNonce,sequence:sequence)
    }
    private static func receiveApproval(_ fd:Int32,hostID:String,api:WorkerClient,key:String,deadline:Date,report:@escaping @Sendable (String) async -> Void) async throws -> Data {
        try nonblocking(fd)
        var one:Int32=1
        guard setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&one,socklen_t(MemoryLayout<Int32>.size))==0 else { throw error("SO_NOSIGPIPE") }
        var challenge=Data(count:16)
        let rc=challenge.withUnsafeMutableBytes{SecRandomCopyBytes(kSecRandomDefault,16,$0.baseAddress!)}
        guard rc==errSecSuccess else { throw WorkerError.invalid("Could not generate session challenge.") }
        try send(fd,data:challenge+Data(repeating:0,count:48),deadline:deadline)
        let client=Data(try read(fd,count:64,deadline:deadline).prefix(16))
        await report("PS5 connected. Deriving session keys…")
        let keys=try await api.derivePairingKeys(client:client,server:challenge,key:key,deadline:deadline,report:report)
        try Task.checkCancellation()
        guard try receiveRecord(fd,keys:keys,sequence:0,deadline:deadline).isEmpty else { throw WorkerError.invalid("Unexpected handshake completion.") }
        let header=try receiveRecord(fd,keys:keys,sequence:1,deadline:deadline)
        try PairingWire.validatePower(header:header)
        var body=Data(),sequence:UInt64=2
        while body.count<88 {
            let chunk=try receiveRecord(fd,keys:keys,sequence:sequence,deadline:deadline)
            guard !chunk.isEmpty,chunk.count<=88-body.count else { throw WorkerError.invalid("Invalid pairing request length.") }
            body.append(chunk);sequence+=1
        }
        return try PairingWire.prefix(body:body,hostID:hostID)
    }
    static func pair(console:LocatedConsole,api:WorkerClient,key:String,report:@escaping @Sendable (String) async -> Void) async throws -> Data {
        guard let peer=IPv4DiscoveryScope.parse(console.ip),IPv4DiscoveryScope.isPrivate(peer),
            let host=PairingWire.hexBytes(console.info.hostID),host.count==6,
            console.info.firmware.utf8.count==8,PairingWire.hexBytes(console.info.firmware) != nil else { throw WorkerError.invalid("Console identity or firmware is invalid. Locate PS5 again.") }
        let local=try localRoute(peer), localIP=IPv4DiscoveryScope.text(local)
        let deadline=Date().addingTimeInterval(180)
        let udp=try socket(true);defer{Darwin.close(udp)}
        let tcp=try socket(false);defer{Darwin.close(tcp)}
        try bind(udp,ip:0,port:1006)
        try bind(tcp,ip:local,port:1004)
        guard Darwin.listen(tcp,1)==0 else { throw error("listen port 1004") }
        try nonblocking(udp);try nonblocking(tcp)
        await report("Ready. On PS5, open System > System Software > Data Transfer and select GarlicTransfer Pairing. Keep this app open.")
        while Date()<deadline {
            try Task.checkCancellation()
            var pollers=[pollfd(fd:udp,events:Int16(POLLIN),revents:0),pollfd(fd:tcp,events:Int16(POLLIN),revents:0)]
            let rc=pollers.withUnsafeMutableBufferPointer{Darwin.poll($0.baseAddress,nfds_t($0.count),200)}
            if rc<0 {if errno==EINTR {continue};throw error("pairing poll")}
            if pollers[0].revents & Int16(POLLIN) != 0 {
                var bytes=[UInt8](repeating:0,count:4096),source=sockaddr_in(),size=socklen_t(MemoryLayout<sockaddr_in>.size)
                let count=bytes.withUnsafeMutableBytes{ buffer in
                    withUnsafeMutablePointer(to:&source){ p in p.withMemoryRebound(to:sockaddr.self,capacity:1){Darwin.recvfrom(udp,buffer.baseAddress,buffer.count,0,$0,&size)} }
                }
                if count>0,UInt32(bigEndian:source.sin_addr.s_addr)==peer,
                    let command=String(decoding:bytes.prefix(count),as:UTF8.self).split(separator:" ",maxSplits:1).first,
                    let reply=PairingWire.reply(command:String(command),localIP:localIP,firmware:console.info.firmware) {
                    let sent=reply.withUnsafeBytes{ buffer in
                        withUnsafePointer(to:&source){ p in p.withMemoryRebound(to:sockaddr.self,capacity:1){Darwin.sendto(udp,buffer.baseAddress,buffer.count,0,$0,size)} }
                    }
                    if sent==reply.count { await report("Answered PS5 discovery. Select GarlicTransfer Pairing on the console.") }
                }
            }
            if pollers[1].revents & Int16(POLLIN) != 0 {
                var source=sockaddr_in(),size=socklen_t(MemoryLayout<sockaddr_in>.size)
                let client=withUnsafeMutablePointer(to:&source){p in p.withMemoryRebound(to:sockaddr.self,capacity:1){Darwin.accept(tcp,$0,&size)}}
                if client<0 { if errno==EINTR || errno==EAGAIN || errno==EWOULDBLOCK {continue};throw error("accept") }
                defer{Darwin.close(client)}
                guard UInt32(bigEndian:source.sin_addr.s_addr)==peer else {continue}
                return try await receiveApproval(client,hostID:console.info.hostID,api:api,key:key,deadline:deadline,report:report)
            }
        }
        throw WorkerError.invalid("No approved PS5 pairing request arrived. Check the PS5 Data Transfer screen and Local Network permission.")
    }
}

enum ConsoleApprovalStore {
    private static func query(_ host:String)->[String:Any] {
        [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"GarlicTransfer.iOS.consoleApproval",kSecAttrAccount as String:host.lowercased()]
    }
    static func load(_ host:String)->Data? {
        var q=query(host);q[kSecReturnData as String]=true;q[kSecMatchLimit as String]=kSecMatchLimitOne
        var result:CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary,&result)==errSecSuccess,let data=result as? Data,data.count==32 else {return nil}
        return data
    }
    static func exists(_ host:String)->Bool {load(host) != nil}
    static func save(_ data:Data,host:String) throws {
        guard data.count==32 else {throw WorkerError.invalid("Invalid approval length")}
        let q=query(host)
        var item=q;item[kSecValueData as String]=data;item[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let code=SecItemAdd(item as CFDictionary,nil)
        if code==errSecDuplicateItem {
            guard SecItemUpdate(q as CFDictionary,[kSecValueData as String:data] as CFDictionary)==errSecSuccess else {throw WorkerError.invalid("Could not update console approval in Keychain")}
        } else if code != errSecSuccess {throw WorkerError.invalid("Could not save console approval in Keychain")}
    }
}
