import UIKit
import WebKit

/// The whole app on screen: one web view with the interface that the desktop app has too.
final class Screen: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let store: Store
    private let bridge: Bridge
    private let web: WKWebView
    private lazy var endAtKeyboard = web.bottomAnchor.constraint(lessThanOrEqualTo: view.keyboardLayoutGuide.topAnchor)

    init() {
        // Lets tests keep their own settings and sign-in.
        store = Store(profile: ProcessInfo.processInfo.environment["YAVLO_PROFILE"])
        bridge = Bridge(client: Client(store: store), store: store)
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(PageFiles(), forURLScheme: PageFiles.scheme)
        configuration.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "yavlo")
        web = WKWebView(frame: .zero, configuration: configuration)
        super.init(nibName: nil, bundle: nil)
        bridge.screen = self
    }

    required init?(coder: NSCoder) { fatalError("Not made from a file.") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "Page")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false // Nothing white before the page is there.
        web.backgroundColor = .clear
        web.scrollView.bounces = false // The page itself never scrolls, only what is in it.
        web.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        web.isInspectable = true
        #endif
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        // Keeps the page clear of the notch and the keyboard, so it needs to know about neither.
        let end = web.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor)
        end.priority = .defaultHigh // The keyboard comes first.
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            end
        ])
        applyTheme()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(leaveScreen), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(comeBack), name: UIApplication.willEnterForegroundNotification, object: nil)
        center.addObserver(self, selector: #selector(moveKeyboard), name: UIResponder.keyboardWillShowNotification, object: nil)
        center.addObserver(self, selector: #selector(moveKeyboard), name: UIResponder.keyboardWillHideNotification, object: nil)
        web.load(URLRequest(url: PageFiles.start))
    }

    @objc private func leaveScreen() { bridge.leaveScreen() }
    @objc private func comeBack() { bridge.comeBack() }

    /// Once the keyboard is gone, its guide still leaves room for the bar with the ✓ that was on top of it. So it only counts until then.
    @objc private func moveKeyboard(_ news: Notification) {
        endAtKeyboard.isActive = news.name == UIResponder.keyboardWillShowNotification
        UIView.animate(withDuration: news.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0) { self.view.layoutIfNeeded() }
    }

    /// The page goes by `prefers-color-scheme`, which follows this.
    func applyTheme() {
        overrideUserInterfaceStyle = switch store.theme {
        case "light": .light
        case "dark": .dark
        default: .unspecified
        }
    }

    /// Tells the page; see `hearNative` in ios/web/bridge.ts.
    func tell(_ channel: String, _ value: Any) {
        web.callAsyncJavaScript("window.hearNative?.(channel, value)", arguments: ["channel": channel, "value": value], in: nil, in: .page)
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
