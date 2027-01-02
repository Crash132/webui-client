import dnssd
import Network
import UIKit

/// The first time that the app reaches for something on the network that the iPhone is in, iOS asks whether it may. It
/// turns everything down until there is an answer, and doesn't say why.
enum LocalNetwork {
    /// Waits for the answer, if that is what keeps the app from this address. Returns whether the app may go there now,
    /// or nothing if iOS isn't in the way.
    static func mayReach(_ address: String) async throws -> Bool? {
        guard let url = URL(string: address), let host = url.host(),
              let port = UInt16(exactly: url.port ?? (url.scheme == "https" ? 443 : 80)).flatMap(NWEndpoint.Port.init)
        else { return nil }
        // Unlike a request, this says what is in the way, and goes on by itself when that is gone.
        let attempt = NWConnection(host: .init(host), port: port, using: .tcp)
        attempt.start(queue: .main)
        defer { attempt.cancel() }
        var wasBarred = false
        var patience = 30
        while patience > 0 {
            try await Task.sleep(for: .milliseconds(100))
            switch attempt.state {
            case .setup, .preparing: break
            case .waiting where isBarred(attempt): wasBarred = true
            default: return wasBarred ? true : nil
            }
            // While iOS asks something, the app isn't active. Otherwise the answer was no.
            if UIApplication.shared.applicationState == .active { patience -= 1 }
        }
        return wasBarred ? false : nil
    }

    private static func isBarred(_ attempt: NWConnection) -> Bool {
        // Names that end in .local are looked up on that network too.
        if case .waiting(.dns(let code)) = attempt.state, code == DNSServiceErrorType(kDNSServiceErr_PolicyDenied) { return true }
        return attempt.currentPath?.unsatisfiedReason == .localNetworkDenied
    }
}
