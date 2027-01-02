import WebKit

/// What is to be opened, as ios/web/artifacts.ts says it.
struct ArtifactPage {
    /// Tells this one from those that were opened before.
    let key: String
    /// Where its files are on the server. The address works as the sign-in to them, and to nothing else.
    let path: String
    /// What it gets to know about how the app looks, as the end of an address.
    let look: String
    /// It has tools, so its page may learn things that mustn't leave.
    let isClosed: Bool
    /// The sites it may connect to.
    let sites: [String]

    init?(_ page: Object) {
        guard let key = page["key"] as? String, let path = page["path"] as? String, let look = page["look"] as? String,
              let isClosed = page["isClosed"] as? Bool, let sites = page["sites"] as? [String] else { return nil }
        (self.key, self.path, self.look, self.isClosed, self.sites) = (key, path, look, isClosed, sites)
    }
}

/// What an artifact gets without a connection: our empty page around it, its own files, and the copy of it for printing.
/// The app fetches the files, so that the web view needs no connection to the server either.
final class ArtifactFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "yavlo-artifact"
    static let host = URL(string: "yavlo-artifact://host/")!
    static let copy = URL(string: "yavlo-artifact://host/copy")!

    /// A page of the artifact couldn't be loaded. Gets what the server answered with, or 0 if it didn't.
    var onFailure: (Int) -> Void = { _ in }
    /// What `copy` has in it.
    var printed = ""

    private let page: ArtifactPage
    private let client: Client
    /// Those that are to be shown as a page, and not loaded by one.
    private var pages: Set<URL> = []
    private var tasks: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(_ page: ArtifactPage, client: Client) {
        self.page = page
        self.client = client
    }

    /// Whether this is one of the artifact's own files, however a server may read the address.
    func isOwn(_ url: URL) -> Bool {
        let path = url.path(percentEncoded: true)
        guard url.scheme == Self.scheme, url.host() == "files", path.hasPrefix(page.path), let plain = path.removingPercentEncoding else { return false }
        return !plain.contains("\\") && !plain.split(separator: "/").contains { $0 == "." || $0 == ".." }
    }

    func willShow(_ url: URL) { pages.insert(url) }

    func load(_ url: URL, method: String = "GET", range: String? = nil) async throws -> (Data, HTTPURLResponse) {
        guard isOwn(url), ["GET", "HEAD"].contains(method) else { throw URLError(.noPermissionsToReadFile) }
        let query = url.query(percentEncoded: true).map { "?\($0)" } ?? ""
        return try await client.artifactFile(url.path(percentEncoded: true) + query, method: method, range: range)
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        tasks[id] = Task {
            do {
                let (data, response) = try await answer(task.request)
                // Nothing may be said to one that WebKit has stopped.
                guard tasks.removeValue(forKey: id) != nil else { return }
                task.didReceive(response)
                task.didReceive(data)
                task.didFinish()
            } catch {
                if tasks.removeValue(forKey: id) != nil { task.didFailWithError(error) }
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        tasks.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    private func answer(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        guard let url = request.url else { throw URLError(.badURL) }
        if url == Self.host { return ours(url, hostPage, "script-src 'none'; object-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'") }
        if url == Self.copy { return ours(url, printed, "sandbox allow-scripts; \(policy); script-src 'none'") }
        let isPage = pages.remove(url) != nil
        do {
            let (data, file) = try await load(url, method: request.httpMethod ?? "GET", range: request.value(forHTTPHeaderField: "Range"))
            if isPage, file.statusCode >= 400 { onFailure(file.statusCode) }
            var headers = [
                // The page has no origin, so even its own files are another site's to it.
                "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin", "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer", "Cache-Control": "no-store", "Content-Security-Policy": policy
            ]
            for name in ["Content-Type", "Content-Range", "Accept-Ranges"] { headers[name] = file.value(forHTTPHeaderField: name) }
            if request.httpMethod != "HEAD" { headers["Content-Length"] = String(data.count) }
            return (data, HTTPURLResponse(url: url, statusCode: file.statusCode, httpVersion: nil, headerFields: headers)!)
        } catch {
            if isPage, !Task.isCancelled { onFailure(0) }
            throw error
        }
    }

    private func ours(_ url: URL, _ html: String, _ policy: String) -> (Data, HTTPURLResponse) {
        (Data(html.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
            "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": policy
        ])!)
    }

    /// Without an entry for forms: one that leads out of the artifact is a link like any other.
    private var policy: String {
        "default-src \(Self.scheme): data: blob: 'unsafe-inline' 'unsafe-eval'" + page.sites.map { " https://\($0) wss://\($0)" }.joined()
    }

    /// Being the parent of its frame is what makes the artifact take this page for the app.
    private var hostPage: String {
        let address = "\(Self.scheme)://files\(page.path)?\(page.look)"
        let sandbox = "allow-scripts allow-forms allow-modals allow-popups" + (page.isClosed ? "" : " allow-downloads")
        return """
            <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
            <style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style>
            <iframe title="Artifact" src="\(Self.attribute(address))" sandbox="\(sandbox)" referrerpolicy="no-referrer"></iframe>
            """
    }

    private static func attribute(_ text: String) -> String {
        text.replacing("&", with: "&amp;").replacing("\"", with: "&quot;").replacing("<", with: "&lt;")
    }
}
