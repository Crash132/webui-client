import Foundation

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
final class Wire: NSObject, URLSessionTaskDelegate {
    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: configuration)
    }()

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request, delegate: self)
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if (300..<400).contains(response.statusCode), let location = response.value(forHTTPHeaderField: "Location"),
           let to = URL(string: location, relativeTo: response.url)?.absoluteURL {
            throw Redirected(to: to)
        }
        return (data, response)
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
