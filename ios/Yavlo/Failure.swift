import Foundation

/// JSON that is only passed on, and has no type of its own here.
typealias Object = [String: Any]

/// Why something didn't work.
struct Failure: Error {
    /// What the server answered with, or 0 if it didn't.
    var status = 0
    var message = ""
    /// What the server said about it. The page finds the message in there, with the same code as the desktop app.
    var body: String?
    /// There was no answer at all, which says less than any other failure.
    var isSilence = false
    /// It looks like iOS didn't even let the request out; see `LocalNetwork`.
    var mayBeBarred = false
    /// The one that the server showed, if that is why.
    var certificate: Certificate?

    var forPage: Object {
        var page: Object = ["ok": false, "status": status, "message": message]
        if let body { page["body"] = body }
        if let certificate { page["certificate"] = certificate.forPage }
        return page
    }
}

extension Failure {
    init(_ error: any Error) {
        switch error {
        case let failure as Failure: self = failure
        case let error as URLError: self.init(error)
        case let redirected as Redirected:
            let to = redirected.to
            self.init(message: "The server redirects to \(to.scheme ?? "")://\(to.host() ?? "")\(to.port.map { ":\($0)" } ?? ""). If that is your server's address, connect to it instead.")
        case let untrusted as Untrusted:
            self.init(message: Self.untrusted, isSilence: true, certificate: untrusted.certificate)
        default: self.init(message: error.localizedDescription)
        }
    }

    private static let untrusted = "The server's certificate isn't trusted, or has changed. Connect again to check it."

    static func isAboutCertificate(_ error: URLError) -> Bool {
        [.serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot].contains(error.code)
    }

    private init(_ error: URLError) {
        isSilence = true
        mayBeBarred = [.notConnectedToInternet, .cannotFindHost, .dnsLookupFailed].contains(error.code)
        switch error.code {
        case .cannotFindHost, .dnsLookupFailed:
            message = "That address couldn't be found. Check the spelling, or your VPN if the server needs one."
        case .cannotConnectToHost:
            message = "Nothing is answering at that address. Is the server running, and is the port right?"
        case .timedOut:
            message = "The server didn't respond in time."
        // iOS says the same when Yavlo isn't allowed on the local network.
        case .notConnectedToInternet:
            message = "You're offline. If the server is on your own network, check that Yavlo is turned on in Settings → Privacy & Security → Local Network."
        case .secureConnectionFailed:
            message = "The server doesn't speak HTTPS on that port. Try http:// instead."
        case _ where Self.isAboutCertificate(error):
            message = Self.untrusted
        default:
            message = "Couldn't reach the server (\(error.localizedDescription))"
        }
    }
}
