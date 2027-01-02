import Network
import UIKit
import UIKit.UIGestureRecognizerSubclass
import WebKit

/// A finger that pulls something. In a web view, some recognizers of WebKit are done after a tenth of a second, such as the one
/// for what a tap highlights. Any other recognizer would end there, and this one goes on.
private final class Pull: UIPanGestureRecognizer {
    /// When the finger last moved or left, in seconds since the iPhone was started. The app may only hear of it later.
    private(set) var at: TimeInterval = 0

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        at = event.timestamp
        super.touchesMoved(touches, with: event)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        at = event.timestamp
        super.touchesEnded(touches, with: event)
    }

    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
}

/// One artifact, in a web view that shares nothing with the app's own. That one is in front and leaves a gap for it.
///
/// It does what src/main/artifact.ts does on the desktop, apart from everything that can be worked out without iOS, such as
/// which sites may be reached. That is up to ios/web/artifacts.ts. The artifact runs in a sandboxed frame without an origin,
/// inside an empty page of ours, and has no way to call the app: its messages go through ios/web/artifact.ts.
///
/// It connects to nothing but its own files until the person allows a site. Several things see to that, and each would do for
/// most of what a page can try:
/// - In WebKit's Lockdown Mode, pages can't make calls (WebRTC), which can carry something off without any request.
/// - Its files come with a policy. WebKit keeps to that, and says what it was that it stopped.
/// - A list of rules stops whatever that doesn't cover, such as looking up names.
/// - The web view has no other way out than the gate, which also makes sure that a name leads out to the internet.
final class Artifact: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, UIGestureRecognizerDelegate {
    let web: WKWebView
    /// What its dialogs and files are shown on.
    weak var screen: Screen?

    private let page: ArtifactPage
    private let files: ArtifactFiles
    private let tell: (Object) -> Void
    private lazy var gate = Gate { [weak self] host, port in try await self?.reach(host, port) ?? [] }
    private var wayOut: ProxyConfiguration?
    private var isClosed = false
    /// When someone last touched it or typed something, unless that has been used up.
    private var touched = Date.distantPast
    /// Where a finger came down at the edge of the screen, and when; see `Pull.at`.
    private var fingerDown = (place: CGPoint.zero, at: TimeInterval.zero)
    /// Where the artifact's own page is, and not one that it has in a frame.
    private var frame: WKFrameInfo?
    private var question: UIAlertController?
    private var waiting: CheckedContinuation<String?, Never>?
    private var questions = 0
    /// Someone has had enough of its questions.
    private var isSilenced = false
    private var downloads: [WKDownload: URL] = [:]
    private var paper: Paper? { didSet { oldValue?.web.removeFromSuperview() } }

    /// Out of reach of the pages.
    private static let world = WKContentWorld.world(name: "Yavlo")
    /// How long after a touch a page may open a link or save a file.
    private static let handsOn: TimeInterval = 5

    /// `tell` gets the news for ios/web/artifacts.ts.
    init(_ page: ArtifactPage, client: Client, tell: @escaping (Object) -> Void) throws {
        self.page = page
        self.tell = { tell($0.merging(["artifact": page.key]) { $1 }) }
        files = ArtifactFiles(page, client: client)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.isLockdownModeEnabled = true
        configuration.setURLSchemeHandler(files, forURLScheme: ArtifactFiles.scheme)
        configuration.allowsInlineMediaPlayback = true
        configuration.preferences.shouldPrintBackgrounds = true
        let controller = configuration.userContentController
        controller.addUserScript(try Self.script("artifact", in: Self.world))
        controller.addUserScript(try Self.script("artifact-page", in: .page))
        web = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        controller.add(self, contentWorld: Self.world, name: "artifact")
        files.onFailure = { [weak self] in self?.tell(["type": "failed", "status": $0]) }
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsLinkPreview = false // It would load the page.
        web.isOpaque = false
        // As around it on the web page.
        web.backgroundColor = UIColor { @Sendable look in look.userInterfaceStyle == .dark ? UIColor(white: 0x17 / 255, alpha: 1) : .white }
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.scrollsToTop = false
        let finger = Pull(target: self, action: #selector(pull))
        finger.maximumNumberOfTouches = 1
        finger.delegate = self
        web.addGestureRecognizer(finger)
        #if DEBUG
        web.isInspectable = true
        #endif
    }

    private static func script(_ name: String, in world: WKContentWorld) throws -> WKUserScript {
        let file = Bundle.main.url(forResource: name, withExtension: "js", subdirectory: "Web")!
        return WKUserScript(source: try String(contentsOf: file, encoding: .utf8), injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world)
    }

    func open() async throws {
        let way = try await gate.start()
        wayOut = way
        web.configuration.websiteDataStore.proxyConfigurations = [way]
        web.configuration.userContentController.add(try await rules())
        guard !isClosed else { throw Failure(message: "This artifact was closed.") }
        web.load(URLRequest(url: ArtifactFiles.host))
    }

    func close() {
        isClosed = true
        question?.dismiss(animated: true)
        answer(nil)
        paper = nil
        gate.close()
        web.stopLoading()
        web.configuration.userContentController.removeAllScriptMessageHandlers()
        web.removeFromSuperview()
    }

    /// From the edge of the screen, a finger pulls it away, back to the chat. What is around it moves along, so that is up to the page.
    @objc private func pull(_ finger: Pull) {
        func tell(_ step: String, _ place: CGPoint, _ at: TimeInterval) {
            self.tell(["type": "finger", "step": step, "x": place.x, "y": place.y, "at": at * 1000])
        }
        let place = finger.location(in: screen?.view)
        switch finger.state {
        case .began:
            tell("touchstart", fingerDown.place, fingerDown.at)
            tell("touchmove", place, finger.at)
        case .changed: tell("touchmove", place, finger.at)
        case .ended: tell("touchend", place, finger.at)
        default: tell("touchcancel", place, finger.at)
        }
    }

    func scrollToTop() {
        if let frame { web.evaluateJavaScript(Screen.goToTop, in: frame, in: Self.world) }
    }

    // Which finger does that: the same one as for what is around it, in src/renderer/src/lib/touch.ts.
    func gestureRecognizer(_ finger: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        let place = touch.location(in: screen?.view)
        guard place.x <= 24 else { return false }
        fingerDown = (place, touch.timestamp)
        return true
    }

    func gestureRecognizerShouldBegin(_ finger: UIGestureRecognizer) -> Bool {
        guard let finger = finger as? Pull else { return false }
        let place = finger.location(in: screen?.view)
        // One that rests first is about to select text.
        return place.x - fingerDown.place.x > abs(place.y - fingerDown.place.y) * 1.3 && finger.at - fingerDown.at < 0.5
    }

    /// Nothing in it scrolls before it is clear that the finger doesn't want that.
    func gestureRecognizer(_ finger: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        other is UIPanGestureRecognizer
    }

    // MARK: - Messages

    /// From the app. `message` is JSON.
    func hear(_ number: Int, _ message: String) {
        web.callAsyncJavaScript("hear(page, JSON.parse(message))", arguments: ["page": number, "message": message], in: nil, in: Self.world)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === web, let news = message.body as? Object else { return }
        let isOurPage = message.frameInfo.isMainFrame
        switch news["type"] as? String {
        case "connect" where isOurPage, "message" where isOurPage, "blocked" where !isOurPage: tell(news)
        case "frame": frame = message.frameInfo
        case "touch": touched = .now
        case "print" where isTouched: tell(news)
        default: break
        }
    }

    private var isTouched: Bool { touched.timeIntervalSinceNow > -Self.handsOn }

    // MARK: - Sites

    /// WebKit asks these about everything that a page loads, and some things that it only prepares.
    private func rules() async throws -> WKContentRuleList {
        var allowed = ["\(ArtifactFiles.scheme):", "blob:", "data:", "about:"]
        for site in page.sites {
            let name = site.replacing(".", with: "\\.")
            allowed += ["https://\(name)/", "wss://\(name)/"]
        }
        func rule(_ action: String, _ pattern: String, _ more: Object = [:]) -> Object {
            ["trigger": more.merging(["url-filter": pattern]) { $1 }, "action": ["type": action]]
        }
        let rules = [rule("block", ".*")] + allowed.map { rule("ignore-previous-rules", "^\($0)") }
            // A new window only ever becomes a link that someone gets to see.
            + [rule("ignore-previous-rules", ".*", ["resource-type": ["popup"]])]
        let text = String(decoding: try JSONSerialization.data(withJSONObject: rules), as: UTF8.self)
        guard let list = try await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "artifact", encodedContentRuleList: text) else {
            throw Failure(message: "Its connections can't be blocked.")
        }
        return list
    }

    /// For the gate: the addresses of a site that may be reached.
    private func reach(_ host: String, _ port: UInt16) async throws -> [Address] {
        let host = host.hasSuffix(".") ? String(host.dropLast()) : host
        let site = host.lowercased() + (port == 443 ? "" : ":\(port)")
        guard !isClosed, page.sites.contains(site), let url = URL(string: "https://\(site)/") else { return [] }
        // A proxy looks names up itself, and what it finds can't be checked. Going around it isn't what its owner wants.
        let isDirect = Self.isDirect(url)
        let addresses = isDirect ? await Address.all(of: host) : []
        if isDirect, addresses.allSatisfy(\.isPublic) { return addresses }
        tell(["type": "refused", "site": site, "why": isDirect ? "network" : "proxy"])
        return []
    }

    private static func isDirect(_ url: URL) -> Bool {
        guard let settings = CFNetworkCopySystemProxySettings()?.takeRetainedValue() else { return true }
        let ways = CFNetworkCopyProxiesForURL(url as CFURL, settings).takeRetainedValue() as? [Object]
        return ways?.first?[kCFProxyTypeKey as String] as? String == kCFProxyTypeNone as String
    }

    /// Where an address at an allowed site leads, if that is somewhere else.
    func follow(_ url: URL) async -> String? {
        guard let wayOut else { return nil }
        do {
            _ = try await Wire(through: wayOut).open(URLRequest(url: url, timeoutInterval: 20))
        } catch let redirected as Redirected {
            return redirected.to.absoluteString
        } catch {}
        return nil
    }

    // MARK: - Links and files

    /// The artifact stays where it is; its links open in the real browser.
    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(action.request.url.map { policy(for: $0, action) } ?? .cancel)
    }

    private func policy(for url: URL, _ action: WKNavigationAction) -> WKNavigationActionPolicy {
        if action.shouldPerformDownload {
            guard !page.isClosed, isTouched else { return .cancel }
            guard files.isOwn(url) else { return .download }
            save(url)
            return .cancel
        }
        guard let target = action.targetFrame else { return follow(link: url) }
        if target.isMainFrame { return url == ArtifactFiles.host ? .allow : .cancel }
        if files.isOwn(url) {
            files.willShow(url)
            return .allow
        }
        if let now = target.request.url, files.isOwn(now) { return follow(link: url) }
        // A frame inside the artifact, such as for a video. Its page is up to the person like anything else that it loads.
        return ["about", "blob", "data"].contains(url.scheme) || url.scheme == "https" && page.sites.contains(Self.site(of: url)) ? .allow : .cancel
    }

    private static func site(of url: URL) -> String {
        (url.host() ?? "").lowercased() + (url.port.map { $0 == 443 ? "" : ":\($0)" } ?? "")
    }

    /// Only what someone did opens a link, and only one, and they get to see its address first.
    private func follow(link url: URL) -> WKNavigationActionPolicy {
        guard isTouched, ["http", "https", "mailto"].contains(url.scheme?.lowercased()) else { return .cancel }
        touched = .distantPast
        tell(["type": "link", "url": url.absoluteString])
        return .cancel
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { _ = follow(link: url) }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { tell(["type": "failed"]) }

    /// One of its own files, which WebKit can't save.
    private func save(_ url: URL) {
        Task {
            guard let (data, _) = try? await files.load(url), let file = try? Screen.place(for: url.lastPathComponent) else { return }
            try? data.write(to: file)
            await screen?.share(file)
        }
    }

    func webView(_ webView: WKWebView, navigationAction action: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename name: String) async -> URL? {
        let file = try? Screen.place(for: name)
        downloads[download] = file
        return file
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = downloads.removeValue(forKey: download), !isClosed else { return }
        Task { await screen?.share(file) }
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) { downloads[download] = nil }

    // MARK: - Questions

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage text: String, initiatedByFrame frame: WKFrameInfo) async {
        _ = await ask(text, canRefuse: false)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage text: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await ask(text) != nil
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt text: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo) async -> String? {
        await ask(text, field: defaultText ?? "")
    }

    /// Returns what was typed, or nothing if the answer was no. The page stands still until then.
    private func ask(_ text: String, field: String? = nil, canRefuse: Bool = true) async -> String? {
        guard !isClosed, !isSilenced, waiting == nil, let screen else { return nil }
        questions += 1
        let question = UIAlertController(title: "This artifact says", message: text, preferredStyle: .alert)
        self.question = question
        if let field { question.addTextField { $0.text = field } }
        if canRefuse { question.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in self?.answer(nil) }) }
        question.addAction(UIAlertAction(title: "OK", style: .default) { [weak self] _ in
            self?.answer(self?.question?.textFields?.first?.text ?? "")
        })
        // A page could go on like this for ever.
        if questions > 1 {
            question.addAction(UIAlertAction(title: "Stop These Messages", style: .destructive) { [weak self] _ in
                self?.isSilenced = true
                self?.answer(nil)
            })
        }
        return await withCheckedContinuation {
            waiting = $0
            screen.front.present(question, animated: true)
        }
    }

    private func answer(_ answer: String?) {
        waiting?.resume(returning: answer)
        waiting = nil
        question = nil
    }

    // MARK: - Paper

    /// Opens iOS's print dialog.
    func print(_ name: String) async throws {
        let formatter = try await formatter()
        let printing = UIPrintInteractionController.shared
        let info = UIPrintInfo.printInfo()
        info.jobName = name
        printing.printInfo = info
        printing.printFormatter = formatter
        printing.present(animated: true) { [weak self] _, _, _ in self?.paper = nil }
    }

    /// Offers it as a PDF.
    func save(_ name: String) async throws {
        let formatter = try await formatter()
        let file = try Screen.place(for: name)
        try Sheets(formatter).pdf().write(to: file)
        paper = nil
        Task { await screen?.share(file) }
    }

    private func formatter() async throws -> UIPrintFormatter {
        guard let frame, let copy = try await web.callAsyncJavaScript("return copy()", in: frame, contentWorld: Self.world) as? String else {
            throw Failure(message: "The artifact isn't open.")
        }
        files.printed = copy
        let paper = Paper(web.configuration)
        self.paper = paper
        // WebKit only does all of its work for what is in a window.
        screen?.view.insertSubview(paper.web, at: 0)
        try await paper.load()
        return paper.web.viewPrintFormatter()
    }
}

/// A copy of an artifact's page, in a web view of its own. In a frame it would be cut wherever a sheet of paper ends.
private final class Paper: NSObject, WKNavigationDelegate {
    let web: WKWebView
    private var loading: CheckedContinuation<Void, any Error>?

    init(_ configuration: WKWebViewConfiguration) {
        web = WKWebView(frame: CGRect(origin: .zero, size: Sheets.paper), configuration: configuration)
        super.init()
        web.navigationDelegate = self
    }

    func load() async throws {
        try await withCheckedThrowingContinuation {
            loading = $0
            web.load(URLRequest(url: ArtifactFiles.copy))
            // Better without a picture than not at all.
            Task {
                try? await Task.sleep(for: .seconds(10))
                end(nil)
            }
        }
    }

    private func end(_ error: (any Error)?) {
        if let error { loading?.resume(throwing: error) } else { loading?.resume() }
        loading = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { end(nil) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { end(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { end(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { end(Failure(message: "It takes too much memory.")) }
}

/// Paper the way it is usual where someone lives, for a PDF.
private nonisolated final class Sheets: UIPrintPageRenderer {
    static let paper = Locale.current.measurementSystem == .us ? CGSize(width: 612, height: 792) : CGSize(width: 595.28, height: 841.89)

    init(_ formatter: UIPrintFormatter) {
        super.init()
        addPrintFormatter(formatter, startingAtPageAt: 0)
    }

    override var paperRect: CGRect { CGRect(origin: .zero, size: Self.paper) }
    override var printableRect: CGRect { paperRect.insetBy(dx: 28, dy: 28) }

    func pdf() -> Data {
        UIGraphicsPDFRenderer(bounds: paperRect).pdfData { pdf in
            let pages = 0..<numberOfPages
            prepare(forDrawingPages: NSRange(pages))
            for page in pages {
                pdf.beginPage()
                drawPage(at: page, in: paperRect)
            }
        }
    }
}
