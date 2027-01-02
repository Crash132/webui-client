import UniformTypeIdentifiers
import WebKit

/// Gives the web view the interface's files, which ios/web/vite.config.ts builds and Xcode copies into the app. At an
/// address of its own the page has an origin, which `file:` addresses don't, so that its modules and storage work.
final class PageFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "yavlo"
    static let start = URL(string: "yavlo://app/index.html")!

    static func isOurs(_ url: URL) -> Bool { url.scheme == scheme && url.host() == "app" }

    private let folder = Bundle.main.resourceURL!.appending(path: "Web", directoryHint: .isDirectory).standardizedFileURL

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, Self.isOurs(url) else { return task.didFailWithError(URLError(.badURL)) }
        let file = folder.appending(path: url.path(percentEncoded: false)).standardizedFileURL
        guard file.path(percentEncoded: false).hasPrefix(folder.path(percentEncoded: false)), let data = try? Data(contentsOf: file) else {
            return task.didFailWithError(URLError(.fileDoesNotExist))
        }
        let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [
            "Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store"
        ])!)
        task.didReceive(data)
        task.didFinish()
    }

    /// Everything is sent at once, so there is nothing to stop.
    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}
