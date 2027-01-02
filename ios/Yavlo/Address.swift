import Foundation
import Network

/// An address as its bytes: four for IPv4, sixteen for IPv6.
nonisolated struct Address: Equatable, Sendable {
    let bytes: [UInt8]

    init(_ bytes: [UInt8]) { self.bytes = bytes }

    init?(_ text: String) {
        guard let data = IPv4Address(text)?.rawValue ?? IPv6Address(text)?.rawValue else { return nil }
        bytes = Array(data)
    }

    var host: NWEndpoint.Host? {
        let data = Data(bytes)
        return IPv4Address(data).map { .ipv4($0) } ?? IPv6Address(data).map { .ipv6($0) }
    }

    /// Everything that isn't an address of a computer on the internet; see src/main/sites.ts.
    private static let reserved = [
        "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
        "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
        "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"
    ].map(Block.init)
    /// All the others of these are private, local or not in use.
    private static let internet6 = Block("2000::/3")
    /// Networks with IPv6 alone reach IPv4 through these, with the IPv4 address at the end.
    private static let nat64 = Block("64:ff9b::/96")

    /// Whether it is out on the internet, and not on this iPhone or a network that it is on.
    var isPublic: Bool {
        if Self.nat64.contains(self) { return Address(Array(bytes.suffix(4))).isPublic }
        if bytes.count == 16, !Self.internet6.contains(self) { return false }
        return !(Self.reserved + Self.nearby()).contains { $0.contains(self) }
    }

    /// Some of them: all that begin with the same bits.
    private nonisolated struct Block {
        let start: Address
        let bits: Int

        init(_ start: Address, _ bits: Int) { (self.start, self.bits) = (start, bits) }

        init(_ text: String) {
            let parts = text.split(separator: "/")
            self.init(Address(String(parts[0]))!, Int(parts[1])!)
        }

        func contains(_ address: Address) -> Bool {
            guard address.bytes.count == start.bytes.count else { return false }
            return zip(start.bytes, address.bytes).enumerated().allSatisfy { index, pair in
                let left = bits - index * 8
                return left >= 8 ? pair.0 == pair.1 : left <= 0 || (pair.0 ^ pair.1) >> (8 - left) == 0
            }
        }
    }

    /// The networks this iPhone is on. With IPv6, the printer next to it can have an address like any on the internet.
    private static func nearby() -> [Block] {
        var first: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&first) == 0 else { return [] }
        defer { freeifaddrs(first) }
        return sequence(first: first) { $0?.pointee.ifa_next }.compactMap(\.?.pointee).flatMap { card -> [Block] in
            guard let own = card.ifa_addr.flatMap(Address.init(of:)) else { return [] }
            let all = own.bytes.count * 8
            let bits = card.ifa_netmask.flatMap(Address.init(of:))?.bytes.reduce(0) { $0 + $1.nonzeroBitCount } ?? all
            // Some VPNs say that all of the internet is their network.
            return [Block(own, all)] + (bits >= (all == 128 ? 32 : 8) ? [Block(own, bits)] : [])
        }
    }

    private init?(of address: UnsafeMutablePointer<sockaddr>) {
        switch Int32(address.pointee.sa_family) {
        case AF_INET:
            bytes = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { withUnsafeBytes(of: $0.pointee.sin_addr) { Array($0) } }
        case AF_INET6:
            bytes = address.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { withUnsafeBytes(of: $0.pointee.sin6_addr) { Array($0) } }
        default: return nil
        }
    }

    /// Looks up a name. The best address comes first.
    static func all(of name: String) async -> [Address] {
        // On a thread of its own, because this waits for the network.
        await withCheckedContinuation { done in
            DispatchQueue.global().async { done.resume(returning: lookUp(name)) }
        }
    }

    private static func lookUp(_ name: String) -> [Address] {
        var hints = addrinfo(), first: UnsafeMutablePointer<addrinfo>?
        hints.ai_socktype = SOCK_STREAM
        hints.ai_flags = AI_ADDRCONFIG
        guard getaddrinfo(name, nil, &hints, &first) == 0 else { return [] }
        defer { freeaddrinfo(first) }
        return sequence(first: first) { $0?.pointee.ai_next }.compactMap { $0?.pointee.ai_addr.flatMap(Address.init(of:)) }
    }
}
