import WebKit

/// Answers the calls from ios/web/bridge.ts.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var screen: Screen?
    private let client: Client
    private let store: Store
    private let pages = SignInSheets()
    private let notices = Notices()
    /// Picks up where the last run left off. The page waits for it before it shows anything.
    private let resumed: Task<Void, Never>

    init(client: Client, store: Store) {
        self.client = client
        self.store = store
        resumed = Task { await client.resume() }
        super.init()
        pages.front = { [weak self] in self?.screen?.front }
        pages.trusts = { store.trusts($0) }
        client.onSignedOut = { [weak self] in self?.screen?.tell("signed-out", $0) }
        client.live.tell = { [weak self] in self?.screen?.tell("live", $0) }
    }

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        // Only the app's own page may ask for things here.
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == PageFiles.scheme,
              let body = message.body as? Object, let call = body["call"] as? String, let args = body["args"] as? [Any]
        else { return replyHandler(nil, "Refused.") }
        Task {
            do {
                replyHandler(["ok": true, "value": try await answer(call, Arguments(args)) ?? NSNull()] as Object, nil)
            } catch {
                replyHandler(Failure(error).forPage, nil)
            }
        }
    }

    /// The page has to start over.
    func forgetPage() { client.forgetPage() }

    func leaveScreen() {
        if store.notifies, client.isReplying { notices.leaveDuringReply() }
        client.leaveScreen()
        screen?.tell("away", NSNull())
    }

    func comeBack() {
        client.comeBack()
        notices.comeBack()
        screen?.tell("back", NSNull())
    }

    private func answer(_ call: String, _ args: Arguments) async throws -> Any? {
        switch call {
        case "state":
            await resumed.value
            return [
                "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                "serverUrl": store.serverUrl, "server": client.server?.forPage as Any? ?? NSNull(),
                "user": client.user as Any? ?? NSNull(), "problem": client.problem?.forPage as Any? ?? NSNull(),
                "settings": store.settings, "liveId": client.live.id as Any? ?? NSNull()
            ] as Object
        case "connect": return try await client.connect(args.value(0))
        case "trustCertificate": client.trust(try args.value(1), on: try args.value(0))
        case "signIn": return try await client.signIn(args.value(0))
        case "verifyCode": return try await client.verifyCode(args.value(0), recovery: args.value(1))
        case "browserSignIn": return try await client.signIn(on: pages)
        case "cancelBrowserSignIn": pages.cancel()
        case "signOut": await client.signOut()
        case "request": return try await client.request(args.value(0), args.value(1), body: args.optional(2))
        case "dataUrl": return try await client.dataUrl(args.value(0))
        case "addToUpload": try client.addToUpload(args.value(0), args.value(1))
        case "upload": return try await client.upload(args.value(0), args.value(1), type: args.value(2))
        case "startChat": try client.startChat(args.value(0), body: args.value(1)) { [weak self] in self?.screen?.tell("piece", $0) }
        case "stopChat": try client.stopChat(args.value(0))
        case "answerLive": try client.live.answer(args.value(0), args.value(1))
        case "declineLive": try client.live.decline(args.value(0))
        case "saveSettings":
            store.settings = try args.value(0)
            screen?.applyTheme()
        case "askToNotify": return await notices.ask()
        case "notify": await notices.tell(try args.value(0), try args.value(1))
        case "share": return try await screen?.share(args.value(0), args.value(1))
        case "openExternal":
            if let url = URL(string: try args.value(0)) { screen?.open(url) }
        default: throw Failure(message: "There is no call named \(call).")
        }
        return nil
    }
}

/// What the page sent along with a call.
private struct Arguments {
    private let all: [Any]
    init(_ all: [Any]) { self.all = all }

    func optional<T>(_ index: Int) -> T? { all.indices.contains(index) ? all[index] as? T : nil }
    func value<T>(_ index: Int) throws -> T {
        guard let value: T = optional(index) else { throw Failure(message: "Argument \(index) of this call makes no sense.") }
        return value
    }
}
