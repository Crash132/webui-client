import UIKit
import UniformTypeIdentifiers
import WebKit

private extension UIView {
    /// Whether what someone types goes here.
    var hasFocus: Bool { isFirstResponder || subviews.contains(where: \.hasFocus) }
}

/// The whole app on screen: one web view with the interface that the desktop app has too.
final class Screen: UIViewController, WKNavigationDelegate, WKUIDelegate, UIScrollViewDelegate {
    private final class Page: WKWebView {
        /// Where it leaves room for what is behind it.
        var gap: CGRect?
        /// Whether a picture may go where the cursor is.
        var allowsPictures = false
        var onPicture: (Data, String) -> Void = { _, _ in }

        /// Without the bar that iOS puts on top of the keyboard. Its arrows and ✓ are for forms, and it takes room from the chat.
        override var inputAccessoryView: UIView? { nil }
        override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
            gap?.contains(point) != true && super.point(inside: point, with: event)
        }

        /// A picture was copied. Where there are words too, those are meant, unless they are only its address on the web.
        private var hasPicture: Bool {
            let copied = UIPasteboard.general
            return allowsPictures && copied.hasImages && (!copied.hasStrings || copied.hasURLs)
        }

        // WebKit only pastes text into a box for text, so iOS wouldn't even offer it for a picture.
        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            action == #selector(paste(_:)) && hasPicture || super.canPerformAction(action, withSender: sender)
        }

        override func paste(_ sender: Any?) {
            guard hasPicture else { return super.paste(sender) }
            let pictures = (0..<UIPasteboard.general.numberOfItems).compactMap(picture)
            for (data, type) in pictures { onPicture(data, type) }
            if pictures.isEmpty, let data = UIPasteboard.general.image?.pngData() { onPicture(data, "image/png") }
        }

        /// One of several that were copied together. It can be there in more than one format.
        private func picture(_ item: Int) -> (Data, String)? {
            for format in [UTType.jpeg, .png, .heic, .gif, .webP] {
                let data = UIPasteboard.general.data(forPasteboardType: format.identifier, inItemSet: [item])?.first
                if let data, !data.isEmpty { return (data, format.preferredMIMEType ?? "") }
            }
            return nil
        }
    }

    private let store: Store
    private let bridge: Bridge
    private let web: Page
    /// Hears about a tap on the clock. iOS only tells something that scrolls, and only if nothing else does that wants to know.
    private let clock = UIScrollView()
    /// Someone waits to hear what came of a file that is being shared.
    private var sharing: CheckedContinuation<Bool, Never>?
    private lazy var endAtKeyboard = web.bottomAnchor.constraint(lessThanOrEqualTo: view.keyboardLayoutGuide.topAnchor)

    init() {
        // Lets tests keep their own settings and sign-in.
        store = Store(profile: ProcessInfo.processInfo.environment["YAVLO_PROFILE"])
        bridge = Bridge(client: Client(store: store), store: store)
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(PageFiles(), forURLScheme: PageFiles.scheme)
        configuration.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "yavlo")
        // The page finds out from this that it is on a phone, also in this app on an iPad.
        configuration.applicationNameForUserAgent = "iPhone"
        web = Page(frame: .zero, configuration: configuration)
        super.init(nibName: nil, bundle: nil)
        bridge.screen = self
    }

    required init?(coder: NSCoder) { fatalError("Not made from a file.") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "Page")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.onPicture = { [weak self] in self?.tell("picture", ["data": $0.base64EncodedString(), "type": $1]) }
        web.isOpaque = false // Nothing white before the page is there.
        web.backgroundColor = .clear
        web.scrollView.bounces = false // The page itself never scrolls, only what is in it.
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.scrollsToTop = false
        #if DEBUG
        web.isInspectable = true
        #endif
        clock.delegate = self
        clock.contentInsetAdjustmentBehavior = .never
        clock.frame = view.bounds
        clock.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        clock.contentSize = CGSize(width: 1, height: 10_000)
        clock.contentOffset.y = 1 // At its top, there would be nothing to do for it.
        view.addSubview(clock)
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        // The page reaches the edges of the screen and leaves room for the camera and the like by itself; see
        // ios/web/phone.css. It knows nothing about the keyboard, though, which it would end up behind.
        let end = web.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        end.priority = .defaultHigh // The keyboard comes first.
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.topAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            end
        ])
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(leaveScreen), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(comeBack), name: UIApplication.willEnterForegroundNotification, object: nil)
        center.addObserver(self, selector: #selector(moveKeyboard), name: UIResponder.keyboardWillShowNotification, object: nil)
        center.addObserver(self, selector: #selector(moveKeyboard), name: UIResponder.keyboardWillHideNotification, object: nil)
        // WebKit makes room for the keyboard as well, in case its web view is behind it. With both, there would be a hole as
        // high as the keyboard.
        for news in [
            UIResponder.keyboardWillShowNotification, UIResponder.keyboardWillHideNotification,
            UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardDidChangeFrameNotification
        ] { center.removeObserver(web, name: news, object: nil) }
        web.load(URLRequest(url: PageFiles.start))
    }

    /// The first time that there is a window.
    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        applyTheme()
    }

    @objc private func leaveScreen() { bridge.leaveScreen() }
    @objc private func comeBack() { bridge.comeBack() }

    /// Without a keyboard its guide is at the bottom of the safe area, and the page goes on below that. So it only counts
    /// while there is one, and if it is for the page. An artifact sees to that by itself, like any other web view.
    @objc private func moveKeyboard(_ news: Notification) {
        endAtKeyboard.isActive = news.name == UIResponder.keyboardWillShowNotification && web.hasFocus
        let duration = news.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0
        // The way the keyboard itself moves.
        let curve = news.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 0
        UIView.animate(withDuration: duration, delay: 0, options: .init(rawValue: curve << 16)) { self.view.layoutIfNeeded() }
    }

    /// The page goes by `prefers-color-scheme`, which follows this, as does all that iOS shows here, such as the clock.
    func applyTheme() {
        view.window?.overrideUserInterfaceStyle = switch store.theme {
        case "light": .light
        case "dark": .dark
        default: .unspecified
        }
    }

    /// Tells the page; see `hearNative` in ios/web/native.ts. In the background, iOS lets the page go on for as long as it
    /// hasn't answered this, so that it can still finish a reply.
    func tell(_ channel: String, _ value: Any) {
        web.callAsyncJavaScript("await window.hearNative?.(channel, value)", arguments: ["channel": channel, "value": value], in: nil, in: .page)
    }

    /// As everywhere in iOS, a tap on the clock goes back to the top. Here it is some part of the page that scrolls.
    func scrollViewShouldScrollToTop(_ clock: UIScrollView) -> Bool {
        if web.gap == nil { web.evaluateJavaScript(Self.goToTop) } else { bridge.scrollArtifactToTop() }
        return false
    }

    /// For what is in the middle of a page. It leaves the end of a chat at once, or that would go on following a reply.
    static let goToTop = """
        for (let it = document.elementFromPoint(innerWidth / 2, innerHeight / 2); it; it = it.parentElement) {
          if (it.scrollTop <= 0) continue
          it.scrollTop -= 60
          it.scrollTo({ top: 0, behavior: 'smooth' })
          break
        }
        """

    /// What is on top right now, for showing something on.
    var front: UIViewController {
        var front: UIViewController = self
        while let next = front.presentedViewController, !next.isBeingDismissed { front = next }
        return front
    }

    func allowPictures(_ may: Bool) { web.allowsPictures = may }

    /// Puts an artifact behind the page, which covers it until there is a gap for it.
    func show(_ artifact: UIView) {
        artifact.frame = view.bounds
        artifact.accessibilityElementsHidden = true
        view.insertSubview(artifact, belowSubview: web)
    }

    /// Without a gap, something of ours is in front of the artifact, or it is about to go.
    func place(_ artifact: UIView?, in gap: CGRect?) {
        web.gap = gap
        artifact?.accessibilityElementsHidden = gap == nil
        if let gap { artifact?.frame = gap } else { artifact?.endEditing(true) }
    }

    /// Where to put a file that is to be shared. It stays there until the next one, because an app may only read it later.
    static func place(for name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appending(path: "Shared", directoryHint: .isDirectory)
        try? FileManager.default.removeItem(at: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appending(path: name.replacing("/", with: "-"), directoryHint: .notDirectory)
    }

    /// Offers a file to other apps, or to be saved. Returns whether anything came of it.
    @discardableResult
    func share(_ file: URL) async -> Bool {
        endSharing(false)
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        // By what Apple says, this can come for a mail that someone began and dropped, and again when the sheet closes.
        sheet.completionWithItemsHandler = { [weak self] _, isDone, _, _ in self?.endSharing(isDone) }
        return await withCheckedContinuation {
            sharing = $0
            front.present(sheet, animated: true)
        }
    }

    private func endSharing(_ isDone: Bool) {
        sharing?.resume(returning: isDone)
        sharing = nil
    }

    func open(_ url: URL) {
        guard ["http", "https", "mailto"].contains(url.scheme?.lowercased()) else { return }
        UIApplication.shared.open(url)
    }

    // The web view only ever shows this app; every link opens in the real browser.
    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        let url = action.request.url
        let isOurs = url.map(PageFiles.isOurs) ?? false
        decisionHandler(isOurs ? .allow : .cancel)
        if let url, !isOurs { open(url) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { open(url) }
        return nil
    }

    /// iOS ends the page when it runs short of memory, mostly while the app is in the background.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        bridge.forgetPage()
        webView.load(URLRequest(url: PageFiles.start))
    }
}
