import Foundation
import Network

/// The server passed a request on to another address, where it was not sent.
struct Redirected: Error {
    let to: URL
}

extension URL {
    /// The part that decides whether two addresses are the same server.
    nonisolated var origin: String {
        let scheme = scheme?.lowercased() ?? ""
        return "\(scheme)://\(host()?.lowercased() ?? ""):\(port ?? (scheme == "https" ? 443 : 80))"
    }
}

/// Every request to the server goes through here. It keeps no cookies and no copies, and it follows redirects only
/// within the same server, because the sign-in would go along to wherever one leads.
@MainActor // Said here because Swift would otherwise go by the delegate, which may be called from anywhere.
final class Wire: NSObject, URLSessionTaskDelegate {
    typealias Pieces = AsyncThrowingStream<String, any Error>

    /// Whether someone has decided to trust this certificate.
    var trusts: (Certificate) -> Bool = { _ in false }
    /// By origin, the last one that was turned down.
    private var refused: [String: Certificate] = [:]
    private let proxy: ProxyConfiguration?
    private lazy var session = makeSession()

    /// With a proxy, everything goes through that.
    init(through proxy: ProxyConfiguration? = nil) { self.proxy = proxy }

    private func makeSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        if let proxy { configuration.proxyConfigurations = [proxy] }
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 3600 // Every request has a limit of its own.
        return URLSession(configuration: configuration)
    }

    /// Open WebUI closes a connection that nothing has used for five seconds. When that crosses with the next request, iOS
    /// sends a GET again by itself. Anything else might then happen twice, so it would fail. It gets a new connection instead.
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let own = request.httpMethod == "GET" ? nil : makeSession()
        defer { own?.finishTasksAndInvalidate() }
        return try await explained(request) {
            let (data, response) = try await (own ?? session).data(for: request, delegate: self)
            return (data, try checked(response))
        }
    }

    /// Sends a request once, and gives the answer bit by bit.
    func open(_ request: URLRequest) async throws -> (Pieces, HTTPURLResponse) {
        let session = makeSession()
        defer { session.finishTasksAndInvalidate() }
        return try await explained(request) {
            let (bytes, response) = try await session.bytes(for: request, delegate: self)
            return (Self.lines(of: bytes), try checked(response))
        }
    }

    /// Adds which certificate it was, if that is why a request failed.
    private func explained<Answer>(_ request: URLRequest, _ ask: () async throws -> Answer) async throws -> Answer {
        do {
            return try await ask()
        } catch let error as URLError where Failure.isAboutCertificate(error) {
            guard let certificate = refused[request.url!.origin] else { throw error }
            throw Untrusted(certificate: certificate)
        }
    }

    private func mayUse(_ certificate: Certificate, for origin: String) -> Bool {
        if trusts(certificate) { return true }
        refused[origin] = certificate
        return false
    }

    nonisolated func urlSession(
        _ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge
    ) async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard let certificate = Certificate(untrusted: challenge.protectionSpace), let origin = task.originalRequest?.url?.origin,
              await mayUse(certificate, for: origin)
        else { return (.performDefaultHandling, nil) }
        return (.useCredential, certificate.exception)
    }

    /// Away from the main thread, because this goes byte by byte. Whole lines never end in the middle of a letter.
    private nonisolated static func lines(of bytes: URLSession.AsyncBytes) -> Pieces {
        Pieces { lines in
            let task = Task {
                var line = Data()
                do {
                    for try await byte in bytes {
                        line.append(byte)
                        guard byte == UInt8(ascii: "\n") else { continue }
                        lines.yield(String(decoding: line, as: UTF8.self))
                        line.removeAll(keepingCapacity: true)
                    }
                    if !line.isEmpty { lines.yield(String(decoding: line, as: UTF8.self)) }
                    lines.finish()
                } catch {
                    lines.finish(throwing: error)
                }
            }
            lines.onTermination = { _ in task.cancel() }
        }
    }

    private func checked(_ response: URLResponse) throws -> HTTPURLResponse {
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if (300..<400).contains(response.statusCode), let location = response.value(forHTTPHeaderField: "Location"),
           let to = URL(string: location, relativeTo: response.url)?.absoluteURL {
            throw Redirected(to: to)
        }
        return response
    }

    nonisolated func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest: URLRequest
    ) async -> URLRequest? {
        guard let from = response.url, let to = newRequest.url, from.origin == to.origin else { return nil }
        var next = newRequest
        // Left out by iOS on every redirect.
        next.setValue(task.originalRequest?.value(forHTTPHeaderField: "Authorization"), forHTTPHeaderField: "Authorization")
        return next
    }
}
