import AuthenticationServices
import Network
import WebKit

/// The server's own sign-in page, for every way to sign in that this app has no form for.
protocol SignInPages {
    /// Shows an address in the browser until that gets sent back to the app, and returns where to.
    func browse(_ url: URL) async throws -> URL
    /// Older servers can't send it back. This shows their page until someone has signed in, and returns their token.
    func token(from server: URL) async throws -> String
    func cancel()
}

/// An address on this iPhone for the server to send the browser back to. It takes none of the app's own, such as
/// yavlo://, so this is where the browser is told to go on to one of those.
final class Callback {
    static let scheme = "yavlo"

    private let state: String
    private var listener: NWListener?
    private var port = NWEndpoint.Port.any
    private var comeBack: (any NSObjectProtocol)?
    var address: String { "http://127.0.0.1:\(port.rawValue)/callback" }

    /// `state` is a secret that only the server gets, so nobody else can make up an answer.
    init(state: String) async throws {
        self.state = state
        try await listen()
        // iOS can close it while someone looks up a code in another app.
        comeBack = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { _ = Task { try? await self?.listen() } }
        }
    }

    func close() {
        listener?.cancel()
        if let comeBack { NotificationCenter.default.removeObserver(comeBack) }
    }

    private func listen() async throws {
        listener?.cancel()
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: port) // Nothing for the network.
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.newConnectionHandler = { [weak self] connection in
            MainActor.assumeIsolated {
                connection.start(queue: .main)
                self?.read(connection, Data())
            }
        }
        for await state in Self.states(of: listener) {
            if case .failed(let error) = state { throw error }
            guard case .ready = state else { continue }
            port = listener.port ?? port
            return
        }
    }

    private static func states(of listener: NWListener) -> AsyncStream<NWListener.State> {
        AsyncStream { states in
            listener.stateUpdateHandler = { state in
                states.yield(state)
                if case .cancelled = state { states.finish() }
            }
            listener.start(queue: .main)
        }
    }

    private func read(_ connection: NWConnection, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 14) { [weak self] data, _, isDone, _ in
            MainActor.assumeIsolated {
                let all = before + (data ?? Data())
                guard let self, all.count < 1 << 14 else { return connection.cancel() }
                guard all.range(of: Data("\r\n\r\n".utf8)) != nil else {
                    return isDone || data == nil ? connection.cancel() : self.read(connection, all)
                }
                let first = String(decoding: all.prefix { $0 != UInt8(ascii: "\r") }, as: UTF8.self).split(separator: " ")
                connection.send(content: Data(self.answer(first.count > 1 ? String(first[1]) : "").utf8), contentContext: .finalMessage, isComplete: true,
                                completion: .contentProcessed { _ in connection.cancel() })
            }
        }
    }

    private func answer(_ target: String) -> String {
        let url = URLComponents(string: target)
        func value(_ name: String) -> String? { url?.queryItems?.first { $0.name == name }?.value }
        guard let url, url.path == "/callback", value("state") == state, value("code")?.isEmpty == false else {
            let text = "That sign-in link isn't valid."
            return "HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\nContent-Length: \(text.utf8.count)\r\nConnection: close\r\n\r\n\(text)"
        }
        return "HTTP/1.1 302 Found\r\nLocation: \(Self.scheme)://signed-in?\(url.percentEncodedQuery ?? "")\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    }
}

/// Shows those pages on top of the app.
final class SignInSheets: NSObject, SignInPages, ASWebAuthenticationPresentationContextProviding {
    /// What to show them on.
    var front: () -> UIViewController? = { nil }
    var trusts: (Certificate) -> Bool = { _ in false }
    private var stop: () -> Void = {}
    private var waiting: CheckedContinuation<URL, any Error>?

    static let cancelled = Failure(message: "Sign-in was cancelled.")

    func cancel() { stop() }

    /// This is the iPhone's own browser, with what it knows already: passwords, passkeys and earlier sign-ins.
    func browse(_ url: URL) async throws -> URL {
        let session = ASWebAuthenticationSession(url: url, callback: .customScheme(Callback.scheme)) { @Sendable [weak self] url, error in
            Task { @MainActor in self?.finish(url, error) }
        }
        session.presentationContextProvider = self
        // It doesn't say so when it is cancelled from here.
        stop = { [weak self] in
            session.cancel()
            self?.finish(nil, nil)
        }
        defer { stop = {} }
        return try await withCheckedThrowingContinuation {
            waiting = $0
            if !session.start() { finish(nil, nil) }
        }
    }

    private func finish(_ url: URL?, _ error: (any Error)?) {
        if let url { waiting?.resume(returning: url) }
        else if let error, (error as? ASWebAuthenticationSessionError)?.code != .canceledLogin { waiting?.resume(throwing: error) }
        else { waiting?.resume(throwing: Self.cancelled) }
        waiting = nil
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        front()?.view.window ?? ASPresentationAnchor()
    }

    func token(from server: URL) async throws -> String {
        guard let front = front() else { throw Self.cancelled }
        let page = TokenPage(server, trusts: trusts)
        let sheet = UINavigationController(rootViewController: page)
        front.present(sheet, animated: true)
        stop = { page.isDone = true }
        defer {
            stop = {}
            sheet.dismiss(animated: true)
        }
        return try await page.token()
    }
}

/// An older server's sign-in page, in a web view that shares nothing with the app and forgets everything at the end.
private final class TokenPage: UIViewController, WKNavigationDelegate, WKUIDelegate {
    var isDone = false
    private let server: URL
    private let trusts: (Certificate) -> Bool
    private let web: WKWebView

    init(_ server: URL, trusts: @escaping (Certificate) -> Bool) {
        self.server = server
        self.trusts = trusts
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        // Some providers refuse to sign anyone in where they see something else than a browser.
        configuration.applicationNameForUserAgent = "Version/\(UIDevice.current.systemVersion) Mobile/15E148 Safari/604.1"
        web = WKWebView(frame: .zero, configuration: configuration)
        super.init(nibName: nil, bundle: nil)
        title = server.host()
        navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.isDone = true })
    }

    required init?(coder: NSCoder) { fatalError("Not made from a file.") }

    override func loadView() {
        web.navigationDelegate = self
        web.uiDelegate = self
        view = web
        web.load(URLRequest(url: server.appending(path: "auth")))
    }

    /// Someone pulled it down.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        isDone = true
    }

    func token() async throws -> String {
        while !isDone {
            try await Task.sleep(for: .milliseconds(600))
            if let token = await found(), !["", "undefined", "null"].contains(token) { return token }
        }
        throw SignInSheets.cancelled
    }

    /// The page keeps it in a cookie or in its storage, depending on the way and the version.
    private func found() async -> String? {
        let cookies = await web.configuration.websiteDataStore.httpCookieStore.allCookies()
        if let token = cookies.first(where: { $0.name == "token" && $0.domain == server.host() })?.value { return token }
        guard web.url?.origin == server.origin else { return nil }
        return try? await web.evaluateJavaScript("localStorage.getItem('token') ?? ''") as? String
    }

    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(["http", "https", "about"].contains(action.request.url?.scheme?.lowercased()) ? .allow : .cancel)
    }

    /// There is only this one window.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        webView.load(action.request)
        return nil
    }

    func webView(
        _ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @MainActor @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let space = challenge.protectionSpace
        Task {
            if let certificate = await Self.untrusted(space), trusts(certificate) { completionHandler(.useCredential, certificate.exception) }
            else { completionHandler(.performDefaultHandling, nil) }
        }
    }

    /// Away from the main thread, because iOS may have to ask the network about a certificate.
    private nonisolated static func untrusted(_ space: URLProtectionSpace) async -> Certificate? { Certificate(untrusted: space) }
}
