import CryptoKit
import Foundation

/// A certificate that iOS doesn't trust, which is normal for one that someone made themselves. They decide, and only
/// about this very certificate on this host.
nonisolated struct Certificate: Sendable {
    let host: String
    /// Written the way the desktop app does.
    let fingerprint: String
    /// What iOS has against it.
    let problem: String
    /// All of it. The page reads the names in there; see ios/web/certificate.ts.
    let contents: Data
    /// Lets a connection go on in spite of it.
    let exception: URLCredential

    /// What a server has shown, if iOS doesn't trust it.
    init?(untrusted space: URLProtectionSpace) {
        var problem: CFError?
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, let trust = space.serverTrust,
              !SecTrustEvaluateWithError(trust, &problem), let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let own = chain.first
        else { return nil }
        host = space.host
        contents = SecCertificateCopyData(own) as Data
        fingerprint = "sha256/" + Data(SHA256.hash(data: contents)).base64EncodedString()
        self.problem = problem.map { ($0 as any Error).localizedDescription } ?? ""
        exception = URLCredential(trust: trust)
    }

    var forPage: Object {
        ["host": host, "fingerprint": fingerprint, "problem": problem, "contents": contents.base64EncodedString()]
    }
}

/// The server showed one that nobody has decided to trust.
nonisolated struct Untrusted: Error {
    let certificate: Certificate
}
